import { useCallback, useContext, useMemo, useRef, useState } from "react";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import {
  ClearSlotResponse,
  FeatureId,
  type HoldTapOptions,
  type Info,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { slotCountOf, supportsDualFunction } from "../device/featureDetect";
import { readSlots } from "../device/readSlots";
import { useUnlockedData } from "../device/useUnlockedData";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { ConnectionClosedError, UserError } from "../rpc/errors";
import { call_rpc } from "../rpc/logging";
import { UndoRedoContext } from "../undoRedo";
import { NOT_READ_YET_TEXT } from "./model";
import {
  getOptions,
  OPTIONS_UNREAD_TEXT,
  type OptionsTarget,
  type OptionsUpdate,
  toHoldTapSettings,
  updateOptions,
  withOptions,
  writeOptionsErrorText,
} from "./options";

async function readSettings(conn: RpcConnection, positionCount: number) {
  const read = (feature: FeatureId, count: number) =>
    readSlots(() => conn, feature, count, OPTIONS_UNREAD_TEXT);

  const settings = toHoldTapSettings(
    await read(FeatureId.FEATURE_HOLD_TAP_GLOBAL, 1),
    await read(FeatureId.FEATURE_HOLD_TAP_POSITIONS, positionCount)
  );
  if (!settings) {
    throw new UserError(OPTIONS_UNREAD_TEXT);
  }

  return settings;
}

// A change that is queued or waits for its answer
interface PendingChange {
  target: OptionsTarget;
  update: OptionsUpdate;
}

// Hold the global options of the dual-function keys and those of single key positions
export function useHoldTapOptions(settingsInfo: Info | null | undefined) {
  const connection = useContext(ConnectionContext);
  const doIt = useContext(UndoRedoContext)?.doIt;

  const isSupported = supportsDualFunction(settingsInfo);
  const positionCount = slotCountOf(
    settingsInfo,
    FeatureId.FEATURE_HOLD_TAP_POSITIONS
  );
  const read = useMemo(
    () =>
      isSupported
        ? (conn: RpcConnection) => readSettings(conn, positionCount)
        : undefined,
    [isSupported, positionCount]
  );
  const { data, latest, setData, failed, refresh } = useUnlockedData(read);

  const [pending, setPending] = useState<PendingChange[]>([]);
  const latestPending = useRef(pending);
  const updatePending = useCallback((changes: PendingChange[]) => {
    latestPending.current = changes;
    setPending(changes);
  }, []);

  // Give a target its options, or the global ones to a key position without any
  const send = useCallback(
    async (target: OptionsTarget, options: HoldTapOptions | undefined) => {
      if (!connection.conn) {
        throw new ConnectionClosedError();
      }

      if (!latest.current) {
        throw new UserError(NOT_READ_YET_TEXT);
      }

      const place =
        target === "global"
          ? { feature: FeatureId.FEATURE_HOLD_TAP_GLOBAL, slot: 0 }
          : { feature: FeatureId.FEATURE_HOLD_TAP_POSITIONS, slot: target };
      const resp = await call_rpc(connection.conn, {
        settings: options
          ? { writeSlot: { ...place, holdTapOptions: options } }
          : { clearSlot: place },
      });

      const isDone = options
        ? resp.settings?.writeSlot === WriteSlotResponse.WRITE_OK
        : resp.settings?.clearSlot === ClearSlotResponse.CLEAR_OK;
      if (!isDone) {
        throw new UserError(writeOptionsErrorText(resp.settings?.writeSlot));
      }

      if (latest.current) {
        setData(withOptions(latest.current, target, options));
      }
    },
    [connection, latest, setData]
  );

  // Change options from what they are when the write runs, and tell whether it was applied
  const changeOptions = useCallback(
    async (target: OptionsTarget, update: OptionsUpdate): Promise<boolean> => {
      const change = { target, update };
      updatePending([...latestPending.current, change]);

      try {
        return !!(await doIt?.(async () => {
          if (!latest.current) {
            throw new UserError(NOT_READ_YET_TEXT);
          }

          const old = getOptions(latest.current, target);
          await send(target, updateOptions(latest.current, target, update));
          return () => send(target, old);
        }));
      } finally {
        updatePending(latestPending.current.filter((c) => c !== change));
      }
    },
    [doIt, latest, send, updatePending]
  );

  const holdTapSettings = useMemo(
    () =>
      data &&
      pending.reduce(
        (result, { target, update }) =>
          withOptions(result, target, updateOptions(result, target, update)),
        data
      ),
    [data, pending]
  );

  return {
    // With the changes that are not answered yet. Undefined until they are read
    holdTapSettings,
    optionsFailed: failed,
    refreshOptions: refresh,
    changeOptions,
  };
}
