import { useEffect, useMemo, useRef, useState } from "react";
import type { GetBehaviorDetailsResponse } from "@zmkfirmware/zmk-studio-ts-client/behaviors";
import type { BehaviorBinding } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import { BehaviorBindingPicker } from "../behaviors/BehaviorBindingPicker";
import {
  KEY_ACTIONS_ID,
  KEY_PRESS_ID,
  LAYER_TAP_ID,
  MOD_TAP_ID,
} from "../behaviors/behaviorIds";
import type { BehaviorMap } from "../device/useDeviceData";
import type { NamedLayer } from "../keyboard/namedLayers";
import {
  type DualFunction,
  type DualFunctionKeys,
  isDualFunction,
  isSameDualFunction,
  isValidAction,
  type KeyOutput,
  readDualFunction,
  slotOf,
} from "./model";

// Shown as the one choice "Dual-function", however the keyboard stores the key
const DUAL_FUNCTION_IDS = [MOD_TAP_ID, LAYER_TAP_ID, KEY_ACTIONS_ID];

const DUAL_FUNCTION_CHOICE: GetBehaviorDetailsResponse = {
  id: KEY_ACTIONS_ID,
  displayName: "Dual-function",
  metadata: [],
};

const NO_ACTION: BehaviorBinding = {
  behaviorId: KEY_PRESS_ID,
  param1: 0,
  param2: 0,
};

const PARTS = [
  { name: "tap", title: "Tap" },
  { name: "hold", title: "Hold" },
] as const;

// Get the tap and hold to start with, where a plain key press becomes the tap
const startActions = (
  output: KeyOutput,
  stored: Partial<DualFunction> | undefined
): DualFunction => ({
  tap:
    stored?.tap ??
    (!isDualFunction(output) && output.behaviorId === KEY_PRESS_ID
      ? output
      : NO_ACTION),
  hold: stored?.hold ?? NO_ACTION,
});

export interface BindingEditorProps {
  // What was chosen last, also while the keyboard has not confirmed it. A choice that equals it is not sent
  output: KeyOutput;
  behaviors: BehaviorMap;
  layers: NamedLayer[];
  // Undefined when the firmware has none
  dualFunctions: DualFunctionKeys | undefined;
  // Shown while the choice is a dual-function key
  dualFunctionNote?: string;
  onChange: (output: KeyOutput) => void;
  // Called while the choice still lacks a valid parameter, tap or hold
  onIncomplete?: (output: KeyOutput) => void;
}

// Pick what a key or a combo does. Mount it anew for another key, and after a change that was not applied
export const BindingEditor = ({
  output,
  behaviors,
  layers,
  dualFunctions,
  dualFunctionNote,
  onChange,
  onIncomplete,
}: BindingEditorProps) => {
  const isSupported = !!dualFunctions;
  const slot = isDualFunction(output) ? undefined : slotOf(output);
  const inSlot = slot === undefined ? undefined : dualFunctions?.slots?.[slot];

  // Depend on the slot of this key only, so a change of another one does not drop a choice that is not complete
  const stored = useMemo(
    () => readDualFunction(output, dualFunctions),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [output, inSlot, isSupported]
  );

  const [chosenId, setChosenId] = useState<number | undefined>();
  const [actions, setActions] = useState(() => startActions(output, stored));
  // What was sent last, or what the keyboard has
  const latest = useRef(stored);

  useEffect(() => {
    latest.current = stored;
    setChosenId(undefined);
    setActions(startActions(output, stored));
  }, [output, stored]);

  const refusedIds = dualFunctions?.refusedIds;
  const { choices, actionChoices } = useMemo(() => {
    const all = Object.values(behaviors);
    if (!isSupported) {
      return { choices: all, actionChoices: [] };
    }

    return {
      choices: [
        ...all.filter(({ id }) => !DUAL_FUNCTION_IDS.includes(id)),
        DUAL_FUNCTION_CHOICE,
      ],
      actionChoices: all.filter(
        ({ id }) => !DUAL_FUNCTION_IDS.includes(id) && !refusedIds?.includes(id)
      ),
    };
  }, [behaviors, isSupported, refusedIds]);

  const shownBinding = useMemo<BehaviorBinding>(
    () =>
      stored || isDualFunction(output)
        ? { behaviorId: KEY_ACTIONS_ID, param1: 0, param2: 0 }
        : output,
    [output, stored]
  );

  const shownId = chosenId ?? shownBinding.behaviorId;
  const isDual = isSupported && shownId === KEY_ACTIONS_ID;
  const layerIds = layers.map(({ id }) => id);
  const isComplete = (next: DualFunction) =>
    PARTS.every(({ name }) =>
      isValidAction(next[name], behaviors, layerIds, stored?.[name])
    );

  const choose = (behaviorId: number) => {
    setChosenId(behaviorId);

    if (isSupported && behaviorId === KEY_ACTIONS_ID) {
      const start = startActions(output, stored);
      setActions(start);
      onIncomplete?.(start);
    }
  };

  const changeAction = (name: keyof DualFunction, action: BehaviorBinding) => {
    const next = { ...actions, [name]: action };
    setActions(next);

    if (!isComplete(next)) {
      onIncomplete?.(next);
    } else if (!isSameDualFunction(next, latest.current)) {
      latest.current = next;
      onChange(next);
    }
  };

  // The tap and hold have pickers of their own, so the choice itself changes nothing
  const unlessDual =
    (change: ((binding: BehaviorBinding) => void) | undefined) =>
    (binding: BehaviorBinding) => {
      if (!isSupported || binding.behaviorId !== KEY_ACTIONS_ID) {
        change?.(binding);
      }
    };

  const isEmpty = !!stored && !stored.tap && !stored.hold;
  const isFromKeymapFile = !isDual && !!refusedIds?.includes(shownId);

  return (
    <div className="flex flex-col gap-2">
      <BehaviorBindingPicker
        binding={shownBinding}
        behaviors={choices}
        layers={layers}
        onBindingChanged={unlessDual(onChange)}
        onIncompleteBinding={unlessDual(onIncomplete)}
        onBehaviorChosen={choose}
      />
      {isFromKeymapFile && (
        <p>
          This key is defined in the keyboard&apos;s keymap file. Its timing
          comes from the firmware and cannot be changed here.
        </p>
      )}
      {isDual && (
        <>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(18rem,1fr))] gap-4">
            {PARTS.map(({ name, title }) => (
              <fieldset key={name} className="flex flex-col gap-1 min-w-0">
                <legend>{title}</legend>
                <BehaviorBindingPicker
                  binding={actions[name]}
                  behaviors={actionChoices}
                  layers={layers}
                  onBindingChanged={(b) => changeAction(name, b)}
                  onIncompleteBinding={(b) => changeAction(name, b)}
                />
              </fieldset>
            ))}
          </div>
          {dualFunctions.readAgain && (
            <div className="flex flex-wrap items-center gap-2">
              <p>The dual-function keys could not be read from the keyboard.</p>
              <button
                type="button"
                className="rounded bg-base-100 hover:bg-base-300 px-3 py-1"
                onClick={dualFunctions.readAgain}
              >
                Read again
              </button>
            </div>
          )}
          {!isComplete(actions) && !(isEmpty && dualFunctions.readAgain) && (
            <p>
              {isEmpty && dualFunctions.slots
                ? "This key has no tap and hold yet."
                : isEmpty
                  ? "The tap and hold of this key are not read from the keyboard yet."
                  : "Choose a tap and a hold. The keyboard gets both together."}
            </p>
          )}
          {dualFunctionNote && <p>{dualFunctionNote}</p>}
        </>
      )}
    </div>
  );
};
