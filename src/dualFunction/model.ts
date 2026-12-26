import type {
  BehaviorBinding,
  Keymap,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  type Slot,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  KEY_ACTIONS_ID,
  KEY_PRESS_ID,
  LAYER_TAP_ID,
  MOD_TAP_ID,
  MOMENTARY_LAYER_ID,
} from "../behaviors/behaviorIds";
import { validateBinding } from "../behaviors/parameters";
import type { ComboSlots } from "../combos/model";
import type { BehaviorMap } from "../device/useDeviceData";

export interface DualFunction {
  tap: BehaviorBinding;
  hold: BehaviorBinding;
}

// What a key or a combo does
export type KeyOutput = BehaviorBinding | DualFunction;

export const isDualFunction = (output: KeyOutput): output is DualFunction =>
  "tap" in output;

// One entry per slot of the keyboard. An empty slot is undefined
export type KeyActionSlots = readonly (DualFunction | undefined)[];

// What the app knows about the dual-function keys of a firmware that has them
export interface DualFunctionKeys {
  // Undefined until they are read
  slots: KeyActionSlots | undefined;
  // Behaviors that can be neither a tap nor a hold
  refusedIds: number[];
  // Set when they could not be read
  readAgain?: () => void;
}

export function toKeyActionSlots(
  slots: Slot[],
  slotCount: number
): KeyActionSlots {
  const result = Array.from<DualFunction | undefined>({ length: slotCount });

  for (const { slot, keyActions } of slots) {
    if (keyActions?.tap && keyActions.hold && slot < slotCount) {
      result[slot] = { tap: keyActions.tap, hold: keyActions.hold };
    }
  }

  return result;
}

// The behavior that holds a key press as the tap together with a hold of this behavior
const DIRECT_IDS: Partial<Record<number, number>> = {
  [KEY_PRESS_ID]: MOD_TAP_ID,
  [MOMENTARY_LAYER_ID]: LAYER_TAP_ID,
};

// Get the binding that holds the tap and the hold itself, or undefined when they need a slot.
// A firmware leaves out Mod-Tap or Layer-Tap when its keymap file does not use it
export function directBinding(
  { tap, hold }: DualFunction,
  behaviors: BehaviorMap
): BehaviorBinding | undefined {
  const behaviorId = DIRECT_IDS[hold.behaviorId];

  return tap.behaviorId === KEY_PRESS_ID &&
    behaviorId !== undefined &&
    behaviors[behaviorId]
    ? { behaviorId, param1: hold.param1, param2: tap.param1 }
    : undefined;
}

export const slotBinding = (slot: number): BehaviorBinding => ({
  behaviorId: KEY_ACTIONS_ID,
  param1: slot,
  param2: 0,
});

export const slotOf = (
  binding: BehaviorBinding | undefined
): number | undefined =>
  binding?.behaviorId === KEY_ACTIONS_ID ? binding.param1 : undefined;

// Get the tap and hold of a key or a combo, which are missing for an empty slot. Get undefined for any other kind of key
export function readDualFunction(
  output: KeyOutput,
  keys: DualFunctionKeys | undefined
): Partial<DualFunction> | undefined {
  if (!keys) {
    return undefined;
  }

  if (isDualFunction(output)) {
    return output;
  }

  const { behaviorId, param1, param2 } = output;
  const tap = { behaviorId: KEY_PRESS_ID, param1: param2, param2: 0 };

  switch (behaviorId) {
    case MOD_TAP_ID:
      return { tap, hold: { behaviorId: KEY_PRESS_ID, param1, param2: 0 } };
    case LAYER_TAP_ID:
      return {
        tap,
        hold: { behaviorId: MOMENTARY_LAYER_ID, param1, param2: 0 },
      };
    case KEY_ACTIONS_ID:
      return keys.slots?.[param1] ?? {};
    default:
      return undefined;
  }
}

// Get the slot of every binding that uses one. A slot is in the list once per use
export const referencedSlots = (
  keymap: Keymap | undefined,
  combos: ComboSlots | undefined
): number[] =>
  [
    ...(keymap?.layers.flatMap(({ bindings }) => bindings) ?? []),
    ...(combos ?? []).map((combo) => combo?.binding),
  ].flatMap((binding) => slotOf(binding) ?? []);

// Get the lowest slot that is not taken
export function lowestSlotOutside(
  taken: ReadonlySet<number>,
  slotCount: number
): number | undefined {
  for (let slot = 0; slot < slotCount; slot++) {
    if (!taken.has(slot)) {
      return slot;
    }
  }

  return undefined;
}

export const isSameBinding = (
  a: BehaviorBinding | undefined,
  b: BehaviorBinding | undefined
) =>
  a?.behaviorId === b?.behaviorId &&
  a?.param1 === b?.param1 &&
  a?.param2 === b?.param2;

export const isSameDualFunction = (
  a: Partial<DualFunction> | undefined,
  b: Partial<DualFunction> | undefined
) => isSameBinding(a?.tap, b?.tap) && isSameBinding(a?.hold, b?.hold);

// Tell whether the keyboard takes an action. It takes one of an unknown behavior only where it already has it
export function isValidAction(
  action: BehaviorBinding,
  behaviors: BehaviorMap,
  layerIds: number[],
  stored?: BehaviorBinding
): boolean {
  const behavior = behaviors[action.behaviorId];
  if (!behavior) {
    return !!stored && isSameBinding(action, stored);
  }

  return validateBinding(
    behavior.metadata,
    layerIds,
    action.param1,
    action.param2
  );
}

export const KEY_ACTIONS_UNREAD_TEXT =
  "The dual-function keys could not be read from the keyboard. Select one and choose Read again.";

export const COMBOS_UNREAD_TEXT =
  "The combos could not be read from the keyboard, so the app cannot tell which keys of this kind they use. Choose Read again under Combos first.";

export const NOT_READ_YET_TEXT =
  "The keyboard's settings are not read yet. Try again in a moment.";

export const UNREADABLE_TEXT =
  "Some saved settings on the keyboard could not be read, so the app cannot tell which keys of this kind are in use. No new one can be made until that is solved. Keys whose tap and hold are plain keys, modifiers or a layer still work.";

export const NO_ROOM_TEXT =
  "The keyboard has no room for another key of this kind. A key whose tap and hold are plain keys, modifiers or a layer needs no room.";

export const HISTORY_CLEARED_TEXT =
  "The undo history was cleared to make room for the new key.";

export function writeActionsErrorText(
  status: WriteSlotResponse | undefined
): string {
  switch (status) {
    case WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR:
    case WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS:
      return "The keyboard refused this tap or hold.";
    default:
      return "The keyboard could not change the key. Try again.";
  }
}
