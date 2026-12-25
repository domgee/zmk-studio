import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { useDevice } from "../device/DeviceContext";
import { ConnectionContext } from "../rpc/ConnectionContext";
import type { Combo, ComboSlots, ComboUpdate } from "./model";
import { hasEnoughKeys, hasValidOutput } from "./validate";

interface Selection {
  // Stays the same when a draft becomes a combo on the keyboard
  id: number;
  slot?: number;
  // A new combo that cannot work yet, so it is only in the app
  draft?: Combo;
  // Too few keys to send, and the keys of the combo they were picked from
  unsentKeys?: { keys: number[]; pickedFrom: number[] };
}

const haveSameItems = <T extends object>(a: T, b: T) =>
  Object.keys({ ...a, ...b }).every((k) => a[k as keyof T] === b[k as keyof T]);

// Select one combo and edit it. The selection stays while the combos are read again, so a draft is not lost
export function useComboEditor(
  combos: ComboSlots | undefined,
  layerIds: number[]
) {
  const connection = useContext(ConnectionContext);
  const { behaviors, createCombo, changeCombo, deleteCombo } = useDevice();
  const [selection, setSelectionState] = useState<Selection | undefined>();
  const latestSelection = useRef(selection);
  const [refusals, setRefusals] = useState(0);
  const lastId = useRef(0);

  const setSelection = useCallback((value: Selection | undefined) => {
    latestSelection.current = value;
    setSelectionState(value);
  }, []);

  const { slot, draft, unsentKeys } = selection ?? {};
  const stored = slot === undefined ? undefined : combos?.[slot];

  // Start over for another keyboard, and after a discard or a restore
  useEffect(() => setSelection(undefined), [connection, setSelection]);

  // Forget unsent keys for good when an undo or redo changes the keys under them, since a later one can bring the old keys back
  useEffect(() => {
    const { current } = latestSelection;
    if (!combos || current?.slot === undefined || !current.unsentKeys) {
      return;
    }

    if (combos[current.slot]?.keyPositions !== current.unsentKeys.pickedFrom) {
      setSelection({ ...current, unsentKeys: undefined });
    }
  }, [combos, setSelection]);

  const shownKeys =
    unsentKeys?.pickedFrom === stored?.keyPositions
      ? unsentKeys?.keys
      : undefined;
  const combo =
    draft ??
    (stored && shownKeys ? { ...stored, keyPositions: shownKeys } : stored);

  const select = (newSlot: number) => {
    if (newSlot !== slot) {
      setSelection({ id: ++lastId.current, slot: newSlot });
    }
  };

  const startDraft = (newDraft: Combo) =>
    setSelection({ id: ++lastId.current, draft: newDraft });

  const changeDraft = async (id: number, next: Combo) => {
    const isComplete =
      hasEnoughKeys(next) && hasValidOutput(next, behaviors, layerIds);
    const created = isComplete ? createCombo(next) : undefined;
    if (!created) {
      setSelection({ id, draft: next });
      return;
    }

    setSelection({ id, slot: created.slot });

    // Go back to the draft when the keyboard refused it, unless the user left it
    const refused = await created.refused;
    const { current } = latestSelection;
    if (refused && current?.id === id) {
      const keyPositions = current.unsentKeys?.keys ?? refused.keyPositions;
      setSelection({ id, draft: { ...refused, keyPositions } });
      setRefusals((count) => count + 1);
    }
  };

  const change = async (update: ComboUpdate) => {
    if (!selection || !combo) {
      return;
    }

    if (haveSameItems(update(combo), combo)) {
      return;
    }

    if (draft) {
      await changeDraft(selection.id, update(draft));
    } else if (slot !== undefined && !(await changeCombo(slot, update))) {
      setRefusals((count) => count + 1);
    }
  };

  const changeKeys = (keyPositions: number[]) => {
    if (!selection || draft || !stored) {
      change((c) => ({ ...c, keyPositions }));
      return;
    }

    if (!hasEnoughKeys({ keyPositions })) {
      const pickedFrom = stored.keyPositions;
      setSelection({
        ...selection,
        unsentKeys: { keys: keyPositions, pickedFrom },
      });
      return;
    }

    setSelection({ ...selection, unsentKeys: undefined });

    // Send nothing when the user picked the old keys again
    if (!haveSameItems(keyPositions, stored.keyPositions)) {
      change((c) => ({ ...c, keyPositions }));
    }
  };

  const remove = () => {
    setSelection(undefined);

    if (slot !== undefined) {
      deleteCombo(slot);
    }
  };

  return {
    // Undefined when the selected slot is empty, for example after the undo of a new combo
    selected:
      selection && combo
        ? { id: selection.id, slot, combo, isDraft: !!draft }
        : undefined,
    // Changes when an edit was not applied, so the fields can start over from the combo
    refusals,
    select,
    startDraft,
    change,
    changeKeys,
    remove,
  };
}
