import {
  type MutableRefObject,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import {
  ClearSlotResponse,
  FeatureId,
  type Info,
  ReadSlotsStatus,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import type { KeptSlot, PlaceOutput } from "../dualFunction/useKeyActions";
import { useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { ConnectionClosedError, UserError } from "../rpc/errors";
import { LockStateContext } from "../rpc/LockStateContext";
import { call_rpc } from "../rpc/logging";
import { UndoRedoContext, type UndoCallback } from "../undoRedo";
import {
  CLEAR_ERROR_TEXT,
  COMBO_GONE_TEXT,
  lowestFreeSlot,
  NO_FREE_SLOT_TEXT,
  SLOT_TAKEN_TEXT,
  toComboSlots,
  toRequest,
  writeErrorText,
  type Combo,
  type ComboSlots,
  type ComboUpdate,
} from "./model";

export async function readCombos(
  conn: RpcConnection,
  slotCount: number
): Promise<ComboSlots> {
  const resp = await call_rpc(conn, {
    settings: {
      readSlots: {
        feature: FeatureId.FEATURE_COMBOS,
        start: 0,
        count: slotCount,
      },
    },
  });

  const read = resp.settings?.readSlots;
  if (read?.status !== ReadSlotsStatus.READ_OK) {
    throw new UserError("The combos could not be read from the keyboard.");
  }

  return toComboSlots(read.slots, slotCount);
}

// A write that is queued or waits for its answer
interface PendingWrite {
  slot: number;
  apply: (combo: Combo | undefined) => Combo | undefined;
  // Set for a new combo, which needs a free slot
  isNew: boolean;
  refused: boolean;
}

const withSlot = (
  combos: ComboSlots,
  slot: number,
  combo: Combo | undefined
): ComboSlots => combos.map((c, i) => (i === slot ? combo : c));

// Get the combos as they will be when every write succeeds
const applyWrites = (combos: ComboSlots | undefined, writes: PendingWrite[]) =>
  combos &&
  writes.reduce(
    (result, { slot, apply }) => withSlot(result, slot, apply(result[slot])),
    combos
  );

// Hold the combos of the keyboard. They are undefined until they are read, and when the keyboard lacks the feature
export function useCombos(
  settingsInfo: Info | null | undefined,
  // Holds what the keyboard confirmed, so a queued write sees what the one before it left behind
  latestConfirmed: MutableRefObject<ComboSlots | undefined>,
  setCombosFailed: (failed: boolean) => void,
  placeOutput: PlaceOutput
) {
  const connection = useContext(ConnectionContext);
  const lockState = useContext(LockStateContext);
  const doIt = useContext(UndoRedoContext)?.doIt;
  const { notify, report } = useNotices();

  const [confirmed, setConfirmedState] = useState<ComboSlots | undefined>();
  const [pendingWrites, setPendingWrites] = useState<PendingWrite[]>([]);
  const latestWrites = useRef(pendingWrites);
  const newestRead = useRef(0);

  const latestConnection = useRef(connection);
  latestConnection.current = connection;

  const slotCount =
    settingsInfo?.features.find((f) => f.id === FeatureId.FEATURE_COMBOS)
      ?.slotCount ?? 0;

  const setConfirmed = useCallback(
    (value: ComboSlots | undefined) => {
      latestConfirmed.current = value;
      setConfirmedState(value);
    },
    [latestConfirmed]
  );

  // Read the combos and allow no edits meanwhile. Call it after a change that the keyboard may have carried over to them
  const refreshCombos = useCallback(async () => {
    const read = ++newestRead.current;
    setConfirmed(undefined);
    setCombosFailed(false);

    if (
      !connection.conn ||
      slotCount === 0 ||
      lockState !== LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED
    ) {
      return;
    }

    try {
      const combos = await readCombos(connection.conn, slotCount);
      if (read === newestRead.current) {
        setConfirmed(combos);
      }
    } catch (e) {
      if (read === newestRead.current) {
        setCombosFailed(true);
        report(e);
      }
    }
  }, [
    connection,
    lockState,
    slotCount,
    setConfirmed,
    setCombosFailed,
    report,
  ]);

  useEffect(() => {
    refreshCombos();

    return () => {
      newestRead.current++;
    };
  }, [refreshCombos]);

  // Show a write in the combos until the returned function is called
  const track = useCallback((write: PendingWrite) => {
    const update = (writes: PendingWrite[]) => {
      latestWrites.current = writes;
      setPendingWrites(writes);
    };

    update([...latestWrites.current, write]);
    return () => update(latestWrites.current.filter((w) => w !== write));
  }, []);

  // Put a combo in a slot, or free the slot without one
  const sendCombo = useCallback(
    async (slot: number, combo: Combo | undefined) => {
      if (!connection.conn) {
        throw new ConnectionClosedError();
      }

      const resp = await call_rpc(connection.conn, {
        settings: toRequest(slot, combo),
      });

      if (combo) {
        const status = resp.settings?.writeSlot;
        if (status !== WriteSlotResponse.WRITE_OK) {
          throw new UserError(writeErrorText(status));
        }
      } else if (resp.settings?.clearSlot !== ClearSlotResponse.CLEAR_OK) {
        throw new UserError(CLEAR_ERROR_TEXT);
      }

      const { current } = latestConfirmed;
      setConfirmed(current && withSlot(current, slot, combo));
    },
    [connection, latestConfirmed, setConfirmed]
  );

  const readSlot = useCallback(
    (slot: number) => {
      if (!latestConnection.current.conn) {
        throw new ConnectionClosedError();
      }

      if (!latestConfirmed.current) {
        throw new UserError("The combos are not read from the keyboard yet.");
      }

      return latestConfirmed.current[slot];
    },
    [latestConfirmed]
  );

  const undoWrite = useCallback(
    async (slot: number, old: Combo | undefined) => {
      const untrack = track({
        slot,
        apply: () => old,
        isNew: false,
        refused: false,
      });

      try {
        readSlot(slot);
        await sendCombo(slot, old);
      } finally {
        untrack();
      }
    },
    [readSlot, sendCombo, track]
  );

  // Send a combo, after its tap and hold when it has new ones, and get how to undo both
  const writeCombo = useCallback(
    async (
      slot: number,
      old: Combo | undefined,
      next: Combo | undefined,
      kept: KeptSlot
    ): Promise<UndoCallback> => {
      if (!next?.output) {
        await sendCombo(slot, next);
        return () => undoWrite(slot, old);
      }

      const { output, ...combo } = next;
      const { binding, undo } = await placeOutput(output, old?.binding, kept);
      // An edit of the output changes nothing else in the combo
      if (undo) {
        return undo;
      }

      await sendCombo(slot, { ...combo, binding });
      return () => undoWrite(slot, old);
    },
    [placeOutput, sendCombo, undoWrite]
  );

  // Queue a write. When it is not applied, get the combo as it was shown, with the edits made meanwhile
  const queueWrite = useCallback(
    async (
      slot: number,
      apply: PendingWrite["apply"],
      isNew = false
    ): Promise<{ done: boolean; shown?: Combo }> => {
      // The new combo this write belongs to, when the keyboard has not confirmed that one yet
      const creation = isNew
        ? undefined
        : latestWrites.current.filter((w) => w.isNew && w.slot === slot).pop();

      const write: PendingWrite = { slot, apply, isNew, refused: false };
      let untrack: (() => void) | undefined = track(write);
      let shown: Combo | undefined;
      const kept: KeptSlot = {};

      const refuse = () => {
        write.refused = true;
        shown = applyWrites(latestConfirmed.current, latestWrites.current)?.[
          slot
        ];
      };

      const done = await doIt?.(async () => {
        // A redo runs this again
        untrack ??= track(write);
        write.refused = false;

        try {
          if (creation?.refused) {
            return null;
          }

          const old = readSlot(slot);
          if (isNew && old) {
            throw new UserError(SLOT_TAKEN_TEXT);
          }

          if (!isNew && !old) {
            throw new UserError(COMBO_GONE_TEXT);
          }

          return await writeCombo(slot, old, apply(old), kept);
        } catch (e) {
          refuse();
          throw e;
        } finally {
          untrack();
          untrack = undefined;
        }
      });

      // Edits were blocked, so the write never started
      if (untrack) {
        refuse();
        untrack();
      }

      return { done: !!done, shown };
    },
    [doIt, latestConfirmed, readSlot, track, writeCombo]
  );

  // Put a new combo in the lowest slot that no other write uses. The promise gives back a combo that was refused
  const createCombo = useCallback(
    (combo: Combo) => {
      const slot = lowestFreeSlot(
        applyWrites(latestConfirmed.current, latestWrites.current) ?? []
      );
      if (slot === undefined) {
        notify(NO_FREE_SLOT_TEXT);
        return undefined;
      }

      const refused = queueWrite(slot, () => combo, true).then(
        ({ done, shown }) => (done ? undefined : shown)
      );
      return { slot, refused };
    },
    [latestConfirmed, notify, queueWrite]
  );

  // Change a combo from what it is when the write runs, and tell whether it was applied
  const changeCombo = useCallback(
    async (slot: number, update: ComboUpdate) =>
      (await queueWrite(slot, (combo) => combo && update(combo))).done,
    [queueWrite]
  );

  const deleteCombo = useCallback(
    (slot: number) => queueWrite(slot, () => undefined),
    [queueWrite]
  );

  const combos = useMemo(
    () => applyWrites(confirmed, pendingWrites),
    [confirmed, pendingWrites]
  );

  return {
    // With the writes that are not answered yet
    combos,
    refreshCombos,
    createCombo,
    changeCombo,
    deleteCombo,
  };
}
