import { useCallback, useContext, useMemo, useRef, useState } from "react";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import {
  FeatureId,
  type Info,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { slotCountOf, supportsLed } from "../device/featureDetect";
import { readSlots } from "../device/readSlots";
import { useUnlockedData } from "../device/useUnlockedData";
import { ConnectionContext } from "../rpc/ConnectionContext";
import {
  ConnectionClosedError,
  LAYER_GONE_TEXT,
  UserError,
} from "../rpc/errors";
import { call_rpc } from "../rpc/logging";
import { UndoRedoContext } from "../undoRedo";
import {
  isSamePart,
  LED_NOT_READ_YET_TEXT,
  LED_UNREAD_TEXT,
  type LedChange,
  type LedPart,
  type LedSettings,
  type LedSizes,
  partOf,
  takePart,
  toLedSettings,
  toWriteRequest,
  writeLedErrorText,
} from "./model";

async function readSettings(
  conn: RpcConnection,
  layerCount: number,
  sizes: LedSizes
) {
  const read = (feature: FeatureId, count: number) =>
    readSlots(() => conn, feature, count, LED_UNREAD_TEXT);

  const settings = toLedSettings(
    await read(FeatureId.FEATURE_LED_COLORS, layerCount),
    await read(FeatureId.FEATURE_LED_PALETTE, 1),
    await read(FeatureId.FEATURE_LED_OPTIONS, 1),
    sizes
  );
  if (!settings) {
    throw new UserError(LED_UNREAD_TEXT);
  }

  return settings;
}

// Hold the colours of the layers, the palette and the options of the LEDs
export function useLedSettings(settingsInfo: Info | null | undefined) {
  const connection = useContext(ConnectionContext);
  const doIt = useContext(UndoRedoContext)?.doIt;

  const isSupported = supportsLed(settingsInfo);
  const limits = settingsInfo?.limits;
  const keyCount = limits?.ledKeyCount ?? 0;
  const paletteSize = limits?.ledPaletteSize ?? 0;
  const layerCount = slotCountOf(settingsInfo, FeatureId.FEATURE_LED_COLORS);
  const read = useMemo(
    () =>
      isSupported
        ? (conn: RpcConnection) =>
            readSettings(conn, layerCount, { keyCount, paletteSize })
        : undefined,
    [isSupported, layerCount, keyCount, paletteSize]
  );
  const { data, latest, setData, failed, refresh } = useUnlockedData(read);

  // The changes that are queued or wait for their answer
  const [pending, setPending] = useState<LedChange[]>([]);
  const latestPending = useRef(pending);
  const updatePending = useCallback((changes: LedChange[]) => {
    latestPending.current = changes;
    setPending(changes);
  }, []);

  // How often a new layer got each id, since the keyboard gives the id of a removed layer to another one
  const newLayers = useRef(new Map<number, number>());
  const noteNewLayer = useCallback((layerId: number) => {
    const count = newLayers.current.get(layerId) ?? 0;
    newLayers.current.set(layerId, count + 1);
  }, []);

  // Write one part as it is in the given settings
  const send = useCallback(
    async (part: LedPart, settings: LedSettings) => {
      if (!connection.conn) {
        throw new ConnectionClosedError();
      }

      if (!latest.current) {
        throw new UserError(LED_NOT_READ_YET_TEXT);
      }

      const resp = await call_rpc(connection.conn, {
        settings: { writeSlot: toWriteRequest(settings, part) },
      });
      const status = resp.settings?.writeSlot;
      if (status !== WriteSlotResponse.WRITE_OK) {
        throw new UserError(writeLedErrorText(status, part, limits));
      }

      if (latest.current) {
        setData(takePart(latest.current, settings, part));
      }
    },
    [connection, latest, limits, setData]
  );

  // Make a change from what the settings are when the write runs, and tell whether something was written
  const changeLed = useCallback(
    async (change: LedChange): Promise<boolean> => {
      const { part, apply, layerIds } = change;
      const countNew = () => layerIds.map((id) => newLayers.current.get(id));
      const countsBefore = countNew();

      updatePending([...latestPending.current, change]);

      try {
        return !!(await doIt?.(async () => {
          // Leave a layer alone that took the id of the one the user saw
          const countsNow = countNew();
          if (countsBefore.some((count, i) => count !== countsNow[i])) {
            throw new UserError(LAYER_GONE_TEXT);
          }

          const old = latest.current;
          if (!old || !partOf(old, part)) {
            throw new UserError(LED_NOT_READ_YET_TEXT);
          }

          const next = apply(old);
          if (isSamePart(old, next, part)) {
            return null;
          }

          await send(part, next);
          return () => send(part, old);
        }));
      } finally {
        updatePending(latestPending.current.filter((c) => c !== change));
      }
    },
    [doIt, latest, send, updatePending]
  );

  const ledSettings = useMemo(
    () => data && pending.reduce((result, { apply }) => apply(result), data),
    [data, pending]
  );

  // Tell whether the settings are there to be changed, also before React has rendered it
  const canChangeLed = useCallback(() => !!latest.current, [latest]);

  return {
    // With the changes that are not answered yet. Undefined until they are read
    ledSettings,
    ledSettingsFailed: failed,
    refreshLedSettings: refresh,
    noteNewLayer,
    canChangeLed,
    changeLed,
  };
}
