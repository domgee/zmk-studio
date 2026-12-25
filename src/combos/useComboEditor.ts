import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useDevice } from "../device/DeviceContext";
import { UserError } from "../rpc/errors";
import { UndoRedoContext } from "../undoRedo";
import { lowestFreeSlot, type Combo, type ComboSlots } from "./model";
import { hasEnoughKeys, hasValidOutput } from "./validate";

// What the editor shows instead of the keyboard's combo, because it is still being sent or cannot be sent yet
interface LocalEdit {
  slot: number;
  combo: Combo;
  // What the keyboard had in the slot when the edit was made
  stored: Combo | undefined;
}

// Select one combo and edit it. A new combo stays a draft in the app until it can work
export function useComboEditor(combos: ComboSlots, layerIds: number[]) {
  const { behaviors, getCombos, setCombo } = useDevice();
  const undoRedo = useContext(UndoRedoContext);
  const [selectedSlot, setSelectedSlot] = useState<number | undefined>();
  const [edit, setEditState] = useState<LocalEdit | undefined>();
  const [refusals, setRefusals] = useState(0);
  const latestEdit = useRef(edit);
  const pendingWrites = useRef(0);

  const setEdit = useCallback((value: LocalEdit | undefined) => {
    latestEdit.current = value;
    setEditState(value);
  }, []);

  // Drop the edit when undo or redo changed the combo under it
  useEffect(() => {
    const { current } = latestEdit;
    if (
      current &&
      pendingWrites.current === 0 &&
      combos[current.slot] !== current.stored
    ) {
      setEdit(undefined);
    }
  }, [combos, setEdit]);

  // Get what the keyboard has in a slot. Undo and redo can also run while the combos are being read again
  const readSlot = (slot: number) => {
    const current = getCombos();
    if (!current) {
      throw new UserError("The combos are not read from the keyboard yet.");
    }

    return current[slot];
  };

  const stored =
    selectedSlot === undefined ? undefined : combos[selectedSlot];
  const combo = edit?.combo ?? stored;

  const select = (slot: number) => {
    if (slot !== selectedSlot) {
      setEdit(undefined);
      setSelectedSlot(slot);
    }
  };

  const startDraft = (draft: Combo) => {
    const slot = lowestFreeSlot(combos);
    if (slot !== undefined) {
      setSelectedSlot(slot);
      setEdit({ slot, combo: draft, stored: undefined });
    }
  };

  // Show what the keyboard has once every write is answered, but keep what was not sent
  const settleEdit = () => {
    const { current } = latestEdit;
    if (!current || pendingWrites.current > 0) {
      return;
    }

    const { slot, combo: shown } = current;
    const answered = getCombos()?.[slot];
    if (!answered) {
      return;
    }

    setEdit(
      hasEnoughKeys(shown)
        ? undefined
        : {
            slot,
            combo: { ...answered, keyPositions: shown.keyPositions },
            stored: answered,
          }
    );
  };

  const send = async (slot: number, patch: Partial<Combo>, whole: Combo) => {
    pendingWrites.current++;

    const done = await undoRedo?.doIt(async () => {
      // Change only the edited fields, since a write queued before this one may have changed others
      const old = readSlot(slot);
      await setCombo(slot, { ...(old ?? whole), ...patch });
      return () => setCombo(slot, old);
    });

    if (!done) {
      setRefusals((count) => count + 1);
    }

    pendingWrites.current--;
    settleEdit();
  };

  const change = (patch: Partial<Combo>) => {
    if (selectedSlot === undefined || !combo) {
      return;
    }

    const fields = Object.keys(patch) as (keyof Combo)[];
    if (fields.every((f) => patch[f] === combo[f])) {
      return;
    }

    const next = { ...combo, ...patch };
    setEdit({ slot: selectedSlot, combo: next, stored });

    const checked = stored ? patch : next;
    const isReady =
      (!checked.keyPositions ||
        hasEnoughKeys({ keyPositions: checked.keyPositions })) &&
      (!checked.binding ||
        hasValidOutput({ binding: checked.binding }, behaviors, layerIds));

    if (isReady) {
      send(selectedSlot, patch, next);
    }
  };

  const remove = () => {
    if (selectedSlot === undefined) {
      return;
    }

    const slot = selectedSlot;
    setEdit(undefined);
    setSelectedSlot(undefined);

    undoRedo?.doIt(async () => {
      const old = readSlot(slot);
      // A draft is not on the keyboard
      if (!old) {
        return null;
      }

      await setCombo(slot, undefined);
      return () => setCombo(slot, old);
    });
  };

  return {
    // Undefined when the selected slot is empty, for example after the undo of a new combo
    selected:
      selectedSlot !== undefined && combo
        ? { slot: selectedSlot, combo, isDraft: !stored }
        : undefined,
    // Changes when an edit was not applied, so the fields can start over from the combo
    refusals,
    select,
    startDraft,
    change,
    remove,
  };
}
