import {
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from "react";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import type {
  BehaviorBinding,
  Keymap,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  FeatureId,
  type Info,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import type { ComboSlots } from "../combos/model";
import { slotCountOf, supportsDualFunction } from "../device/featureDetect";
import type { BehaviorMap } from "../device/useDeviceData";
import { readSlots } from "../device/readSlots";
import { useUnlockedData } from "../device/useUnlockedData";
import { useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { ConnectionClosedError, UserError } from "../rpc/errors";
import { call_rpc } from "../rpc/logging";
import { UndoRedoContext, type UndoCallback } from "../undoRedo";
import {
  COMBOS_UNREAD_TEXT,
  directBinding,
  type DualFunction,
  type DualFunctionKeys,
  HISTORY_CLEARED_TEXT,
  isDualFunction,
  KEY_ACTIONS_UNREAD_TEXT,
  type KeyOutput,
  lowestSlotOutside,
  NO_ROOM_TEXT,
  NOT_READ_YET_TEXT,
  referencedSlots,
  slotBinding,
  slotOf,
  toKeyActionSlots,
  UNREADABLE_TEXT,
  writeActionsErrorText,
} from "./model";

export const readKeyActions = async (
  source: () => RpcConnection,
  slotCount: number
) =>
  toKeyActionSlots(
    await readSlots(
      source,
      FeatureId.FEATURE_KEY_ACTIONS,
      slotCount,
      KEY_ACTIONS_UNREAD_TEXT
    ),
    slotCount
  );

// The slot an action picked. Keep it for a redo, since later steps can refer to it
export interface KeptSlot {
  slot?: number;
}

export interface PlacedOutput {
  binding: BehaviorBinding;
  // Set when only the actions behind the old binding changed, so the binding needs no write
  undo?: UndoCallback;
}

export type PlaceOutput = (
  output: KeyOutput,
  old: BehaviorBinding | undefined,
  kept: KeptSlot
) => Promise<PlacedOutput>;

// Hold the taps and holds that do not fit in a key itself. The keyboard frees the unused ones on Save
export function useKeyActions(
  settingsInfo: Info | null | undefined,
  getKeymap: () => Keymap | undefined,
  confirmedCombos: RefObject<ComboSlots | undefined>,
  combosFailed: boolean,
  behaviors: BehaviorMap
) {
  const connection = useContext(ConnectionContext);
  const { historyId, clearOlderHistory, onActionStart } =
    useContext(UndoRedoContext) ?? {};
  const { notify } = useNotices();

  const isSupported = supportsDualFunction(settingsInfo);
  const slotCount = isSupported
    ? slotCountOf(settingsInfo, FeatureId.FEATURE_KEY_ACTIONS)
    : 0;
  const hasCombos = slotCountOf(settingsInfo, FeatureId.FEATURE_COMBOS) > 0;
  const unreadableRecords = settingsInfo?.unreadableRecords ?? 0;

  const read = useMemo(
    () =>
      slotCount > 0
        ? (conn: RpcConnection) => readKeyActions(() => conn, slotCount)
        : undefined,
    [slotCount]
  );
  const {
    data: slots,
    latest: latestSlots,
    setData: setSlots,
    failed: keyActionsFailed,
    refresh: refreshKeyActions,
  } = useUnlockedData(read);

  // The slots that a step of the history can still refer to
  const reservations = useRef({ historyId: -1, slots: new Set<number>() });

  const getReserved = useCallback(() => {
    const current = historyId?.() ?? 0;
    if (reservations.current.historyId !== current) {
      reservations.current = { historyId: current, slots: new Set() };
    }

    return reservations.current.slots;
  }, [historyId]);

  const getReferences = useCallback(
    () => referencedSlots(getKeymap(), confirmedCombos.current ?? undefined),
    [getKeymap, confirmedCombos]
  );

  // Reserve the used slots before every action, since the action can take the last reference away
  useEffect(
    () =>
      onActionStart?.(() => {
        const reserved = getReserved();
        getReferences().forEach((slot) => reserved.add(slot));
      }),
    [onActionStart, getReserved, getReferences]
  );

  // Refuse to go on until everything that can refer to a slot is known
  const requireReferences = useCallback(() => {
    if (!latestSlots.current && keyActionsFailed) {
      throw new UserError(KEY_ACTIONS_UNREAD_TEXT);
    }

    const needsCombos = hasCombos && !confirmedCombos.current;
    if (needsCombos && combosFailed) {
      throw new UserError(COMBOS_UNREAD_TEXT);
    }

    if (!getKeymap() || !latestSlots.current || needsCombos) {
      throw new UserError(NOT_READ_YET_TEXT);
    }
  }, [
    getKeymap,
    latestSlots,
    keyActionsFailed,
    hasCombos,
    confirmedCombos,
    combosFailed,
  ]);

  // Pick a slot that nothing refers to. Call it only inside an action of the undo queue
  const pickSlot = useCallback((): number => {
    if (unreadableRecords > 0) {
      throw new UserError(UNREADABLE_TEXT);
    }

    const live = new Set(getReferences());
    let slot = lowestSlotOutside(
      new Set([...live, ...getReserved()]),
      slotCount
    );

    if (slot === undefined) {
      slot = lowestSlotOutside(live, slotCount);
      if (slot === undefined) {
        throw new UserError(NO_ROOM_TEXT);
      }

      // Clear before the slot is written, so no older step can bring back a key with other actions
      clearOlderHistory?.();
      notify(HISTORY_CLEARED_TEXT);
      live.forEach((used) => getReserved().add(used));
    }

    getReserved().add(slot);
    return slot;
  }, [
    unreadableRecords,
    getReferences,
    getReserved,
    slotCount,
    clearOlderHistory,
    notify,
  ]);

  const sendKeyActions = useCallback(
    async (slot: number, actions: DualFunction) => {
      if (!connection.conn) {
        throw new ConnectionClosedError();
      }

      // A read that still runs could bring back the actions from before this write
      if (!latestSlots.current) {
        throw new UserError(NOT_READ_YET_TEXT);
      }

      const { tap, hold } = actions;
      const resp = await call_rpc(connection.conn, {
        settings: {
          writeSlot: {
            feature: FeatureId.FEATURE_KEY_ACTIONS,
            slot,
            keyActions: { tap, hold },
          },
        },
      });

      const status = resp.settings?.writeSlot;
      if (status !== WriteSlotResponse.WRITE_OK) {
        throw new UserError(writeActionsErrorText(status));
      }

      const { current } = latestSlots;
      setSlots(current?.map((s, i) => (i === slot ? actions : s)));
    },
    [connection, latestSlots, setSlots]
  );

  // Put a tap and hold on the keyboard when they need a slot, and get the binding for them.
  // Call it only inside an action of the undo queue, with the binding it replaces
  const placeOutput: PlaceOutput = useCallback(
    async (output, old, kept) => {
      if (!isDualFunction(output)) {
        return { binding: output };
      }

      const direct = directBinding(output, behaviors);
      if (direct) {
        return { binding: direct };
      }

      requireReferences();

      // Write to the slot of the key only when its actions are known, since an empty one can stand for a damaged record
      const ownSlot = slotOf(old);
      const oldActions =
        ownSlot === undefined ? undefined : latestSlots.current?.[ownSlot];
      if (old && ownSlot !== undefined && oldActions) {
        const uses = getReferences().filter((slot) => slot === ownSlot);
        if (uses.length === 1) {
          await sendKeyActions(ownSlot, output);
          return {
            binding: old,
            undo: () => sendKeyActions(ownSlot, oldActions),
          };
        }
      }

      kept.slot ??= pickSlot();
      await sendKeyActions(kept.slot, output);
      return { binding: slotBinding(kept.slot) };
    },
    [
      behaviors,
      getReferences,
      latestSlots,
      pickSlot,
      requireReferences,
      sendKeyActions,
    ]
  );

  const refusedIds = settingsInfo?.keyActionRefusedBehaviors;
  const dualFunctions = useMemo<DualFunctionKeys | undefined>(
    () =>
      isSupported
        ? {
            slots,
            refusedIds: refusedIds ?? [],
            readAgain: keyActionsFailed ? refreshKeyActions : undefined,
          }
        : undefined,
    [isSupported, slots, refusedIds, keyActionsFailed, refreshKeyActions]
  );

  return {
    // Undefined when the firmware has no dual-function keys
    dualFunctions,
    placeOutput,
  };
}
