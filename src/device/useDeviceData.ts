import {
  SetStateAction,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  ErrorConditions,
  MetaError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import type { GetBehaviorDetailsResponse } from "@zmkfirmware/zmk-studio-ts-client/behaviors";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import type { Keymap } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";

import type { ComboSlots } from "../combos/model";
import { useCombos } from "../combos/useCombos";
import type { KeyOutput } from "../dualFunction/model";
import { useHoldTapOptions } from "../dualFunction/useHoldTapOptions";
import { useKeyActions } from "../dualFunction/useKeyActions";
import { useLedPreview } from "../led/useLedPreview";
import { useLedSettings } from "../led/useLedSettings";
import { useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { LockStateContext } from "../rpc/LockStateContext";
import { call_rpc } from "../rpc/logging";
import { useConnectedDeviceData } from "../rpc/useConnectedDeviceData";
import { useSub } from "../usePubSub";
import { readSettingsInfo } from "./featureDetect";

export type BehaviorMap = Record<number, GetBehaviorDetailsResponse>;

function useBehaviors(): BehaviorMap {
  const connection = useContext(ConnectionContext);
  const lockState = useContext(LockStateContext);
  const { report } = useNotices();

  const [behaviors, setBehaviors] = useState<BehaviorMap>({});

  useEffect(() => {
    setBehaviors({});

    if (
      !connection.conn ||
      lockState != LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED
    ) {
      return;
    }

    let ignore = false;

    async function load(conn: RpcConnection) {
      const list = await call_rpc(conn, {
        behaviors: { listAllBehaviors: true },
      });

      const map: BehaviorMap = {};
      for (const behaviorId of list.behaviors?.listAllBehaviors?.behaviors ||
        []) {
        if (ignore) {
          return;
        }

        try {
          const resp = await call_rpc(conn, {
            behaviors: { getBehaviorDetails: { behaviorId } },
          });
          const details = resp.behaviors?.getBehaviorDetails;

          if (details) {
            map[details.id] = details;
          }
        } catch (e) {
          // Leave out only a behavior the keyboard cannot describe
          if (
            !(e instanceof MetaError) ||
            e.condition === ErrorConditions.UNLOCK_REQUIRED
          ) {
            throw e;
          }

          console.error("No details for behavior", behaviorId, e);
        }
      }

      if (!ignore) {
        setBehaviors(map);
      }
    }

    load(connection.conn).catch((e) => {
      if (!ignore) {
        report(e);
      }
    });

    return () => {
      ignore = true;
    };
  }, [connection, lockState, report]);

  return behaviors;
}

function useLayouts() {
  const [response] = useConnectedDeviceData(
    { keymap: { getPhysicalLayouts: true } },
    (r) => r.keymap?.getPhysicalLayouts,
    true
  );
  const [selectedPhysicalLayoutIndex, setSelectedPhysicalLayoutIndex] =
    useState(0);

  // Select in the same render as the layouts appear, since the index must fit them
  const [seen, setSeen] = useState(response);
  if (seen !== response) {
    setSeen(response);
    setSelectedPhysicalLayoutIndex(response?.activeLayoutIndex || 0);
  }

  const latest = useRef(selectedPhysicalLayoutIndex);
  latest.current = selectedPhysicalLayoutIndex;

  // Get the layout the keyboard uses after every finished change, also before React has rendered it
  const getSelectedPhysicalLayoutIndex = useCallback(() => latest.current, []);

  const selectPhysicalLayoutIndex = useCallback((index: number) => {
    latest.current = index;
    setSelectedPhysicalLayoutIndex(index);
  }, []);

  return {
    layouts: response?.layouts,
    selectedPhysicalLayoutIndex,
    getSelectedPhysicalLayoutIndex,
    setSelectedPhysicalLayoutIndex: selectPhysicalLayoutIndex,
  };
}

function useKeymap() {
  const [keymap, setKeymapState] = useConnectedDeviceData<Keymap>(
    { keymap: { getKeymap: true } },
    (r) => r.keymap?.getKeymap,
    true
  );

  const latest = useRef(keymap);
  latest.current = keymap;

  // Get the keymap with every finished edit, also before React has rendered it
  const getKeymap = useCallback(() => latest.current, []);

  const setKeymap = useCallback(
    (action: SetStateAction<Keymap | undefined>) => {
      latest.current =
        typeof action === "function" ? action(latest.current) : action;
      setKeymapState(latest.current);
    },
    [setKeymapState]
  );

  return { keymap, getKeymap, setKeymap };
}

// An output of a key that is queued or waits for its answer
interface PendingOutput {
  layerId: number;
  keyPosition: number;
  output: KeyOutput;
}

// Keep the outputs on their way here, since the keys can be hidden and shown again before the answer
function usePendingOutputs() {
  const connection = useContext(ConnectionContext);
  const [pendingOutputs, setPendingOutputs] = useState<PendingOutput[]>([]);

  useEffect(() => setPendingOutputs([]), [connection]);

  // Keep an output in the list until the returned function is called
  const trackOutput = useCallback((pending: PendingOutput) => {
    setPendingOutputs((outputs) => [...outputs, pending]);
    return () =>
      setPendingOutputs((outputs) => outputs.filter((o) => o !== pending));
  }, []);

  return { pendingOutputs, trackOutput };
}

function useSettingsInfo() {
  const connection = useContext(ConnectionContext);
  const { notify, report } = useNotices();

  // Undefined while it is not known, which is also the case after a failed request. Null when the firmware lacks the service
  const [settingsInfo, setSettingsInfo] = useState<Info | null | undefined>(
    undefined
  );
  const announcedFor = useRef<RpcConnection | null>(null);

  const missing = settingsInfo === null;

  // Read the info again. Without the service nothing is sent
  const refreshInfo = useCallback(async () => {
    if (!connection.conn || missing) {
      return null;
    }

    const info = await readSettingsInfo(connection.conn);
    setSettingsInfo(info);
    return info;
  }, [connection, missing]);

  useEffect(() => {
    if (!connection.conn) {
      setSettingsInfo(undefined);
      return;
    }

    let ignore = false;

    async function load(rpc: RpcConnection) {
      const info = await readSettingsInfo(rpc);
      if (ignore) {
        return;
      }

      setSettingsInfo(info);

      // Tell this once per connection
      if (info && announcedFor.current !== rpc) {
        announcedFor.current = rpc;

        if (info.lastSaveInterrupted) {
          notify(
            "The last save was cut off, so check your latest changes."
          );
        }

        if (info.unreadableRecords > 0) {
          notify(
            "Some saved settings could not be read. They show their built-in version."
          );
        }
      }
    }

    load(connection.conn).catch((e) => {
      if (!ignore) {
        report(e);
      }
    });

    return () => {
      ignore = true;
    };
  }, [connection, notify, report]);

  return { settingsInfo, refreshInfo };
}

// Keep the last state the keyboard told, also while it is locked and refuses the question
function useUnsaved(settingsInfo: Info | null | undefined) {
  const connection = useContext(ConnectionContext);
  const [checked] = useConnectedDeviceData<boolean>(
    { keymap: { checkUnsavedChanges: true } },
    (r) => r.keymap?.checkUnsavedChanges,
    true
  );
  const [unsaved, setUnsavedState] = useState(false);
  const latest = useRef(false);

  const setUnsaved = useCallback((value: boolean) => {
    latest.current = value;
    setUnsavedState(value);
  }, []);

  // Get the state the keyboard told last, also before React has rendered it
  const getUnsaved = useCallback(() => latest.current, []);

  // Call after a successful save, discard or reset, since a stock firmware does not tell that a reset cleared the changes
  const markSaved = useCallback(() => setUnsaved(false), [setUnsaved]);

  useSub("rpc_notification.keymap.unsavedChangesStatusChanged", setUnsaved);

  // Let this answer only add changes, since a stock firmware leaves out renamed layers
  useEffect(() => {
    if (checked) {
      setUnsaved(true);
    }
  }, [checked, setUnsaved]);

  useEffect(() => {
    if (settingsInfo) {
      setUnsaved(settingsInfo.unsaved);
    }
  }, [settingsInfo, setUnsaved]);

  useEffect(() => {
    if (!connection.conn) {
      setUnsaved(false);
    }
  }, [connection, setUnsaved]);

  return { unsaved, getUnsaved, markSaved };
}

export function useDeviceData() {
  const connection = useContext(ConnectionContext);
  const info = useSettingsInfo();
  const behaviors = useBehaviors();
  const layouts = useLayouts();
  const keymap = useKeymap();
  const outputs = usePendingOutputs();
  const confirmedCombos = useRef<ComboSlots | undefined>();
  const [combosFailed, setCombosFailed] = useState(false);
  const keyActions = useKeyActions(
    info.settingsInfo,
    keymap.getKeymap,
    confirmedCombos,
    combosFailed,
    behaviors
  );
  const combos = useCombos(
    info.settingsInfo,
    confirmedCombos,
    setCombosFailed,
    keyActions.placeOutput
  );
  const options = useHoldTapOptions(info.settingsInfo);
  const led = useLedSettings(info.settingsInfo);
  const ledPreview = useLedPreview(info.settingsInfo);
  const unsaved = useUnsaved(info.settingsInfo);
  const [selectedLayerIndex, setSelectedLayerIndex] = useState(0);

  useEffect(() => {
    setSelectedLayerIndex(0);
  }, [connection]);

  const lastLayerIndex = keymap.keymap && keymap.keymap.layers.length - 1;
  useEffect(() => {
    if (lastLayerIndex !== undefined && selectedLayerIndex > lastLayerIndex) {
      setSelectedLayerIndex(lastLayerIndex);
    }
  }, [lastLayerIndex, selectedLayerIndex]);

  return {
    ...info,
    behaviors,
    ...layouts,
    ...keymap,
    ...outputs,
    ...keyActions,
    ...combos,
    combosFailed,
    ...options,
    ...led,
    ledPreview,
    ...unsaved,
    selectedLayerIndex,
    setSelectedLayerIndex,
  };
}

export type DeviceData = ReturnType<typeof useDeviceData>;
