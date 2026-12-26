import { describe, expect, it } from "vitest";
import type { BehaviorBinding } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  KEY_ACTIONS_ID,
  KEY_PRESS_ID,
  LAYER_TAP_ID,
  MOD_TAP_ID,
  MOMENTARY_LAYER_ID,
} from "../behaviors/behaviorIds";
import {
  directBinding,
  lowestSlotOutside,
  readDualFunction,
  referencedSlots,
  slotBinding,
} from "./model";

const action = (
  behaviorId: number,
  param1 = 0,
  param2 = 0
): BehaviorBinding => ({ behaviorId, param1, param2 });

// Right GUI and A, which needs all 32 bits
const SHORTCUT = 0x80070004;
const LEFT_SHIFT = 0x700e1;
const MUTE = 0xc00e2;
const BLUETOOTH = 9;

const key = action(KEY_PRESS_ID, SHORTCUT);
const shift = action(KEY_PRESS_ID, LEFT_SHIFT);
const media = action(KEY_PRESS_ID, MUTE);
const layer = action(MOMENTARY_LAYER_ID, 5);
const other = action(BLUETOOTH, 3, 2);

const behaviors = Object.fromEntries(
  [MOD_TAP_ID, LAYER_TAP_ID].map((id) => [
    id,
    { id, displayName: "", metadata: [] },
  ])
);

describe("directBinding", () => {
  it.each([
    [key, shift, action(MOD_TAP_ID, LEFT_SHIFT, SHORTCUT)],
    [media, key, action(MOD_TAP_ID, SHORTCUT, MUTE)],
    [key, layer, action(LAYER_TAP_ID, 5, SHORTCUT)],
  ])("stores tap %o and hold %o in the key itself", (tap, hold, binding) => {
    expect(directBinding({ tap, hold }, behaviors)).toEqual(binding);
    expect(
      readDualFunction(binding, { slots: undefined, refusedIds: [] })
    ).toEqual({ tap, hold });
  });

  it.each([
    [other, shift],
    [key, other],
    [layer, key],
    [layer, layer],
  ])("needs a slot for tap %o and hold %o", (tap, hold) => {
    expect(directBinding({ tap, hold }, behaviors)).toBeUndefined();
  });
});

describe("readDualFunction", () => {
  const inSlot = { tap: key, hold: other };
  const keys = { slots: [undefined, inSlot], refusedIds: [] };

  it("finds the tap and hold of a slot, and none in an empty one", () => {
    expect(readDualFunction(slotBinding(1), keys)).toBe(inSlot);
    expect(readDualFunction(slotBinding(0), keys)).toEqual({});
  });

  it("gives nothing for other keys and for a firmware without the feature", () => {
    expect(readDualFunction(key, keys)).toBeUndefined();
    expect(
      readDualFunction(action(MOD_TAP_ID, 1, 2), undefined)
    ).toBeUndefined();
  });
});

it("lists the slot of every key and combo that uses one", () => {
  const layers = [
    { id: 0, name: "", bindings: [key, slotBinding(2)] },
    { id: 4, name: "", bindings: [slotBinding(2), action(BLUETOOTH, 7)] },
  ];
  const combo = {
    keyPositions: [0, 1],
    layerMask: 1,
    windowMs: 50,
    idleMs: 0,
    releaseOnLastKey: false,
    enabled: false,
    binding: action(KEY_ACTIONS_ID, 0),
  };

  expect(
    referencedSlots({ layers, availableLayers: 0, maxLayerNameLength: 0 }, [
      undefined,
      combo,
    ])
  ).toEqual([2, 2, 0]);
});

it("picks the lowest slot that is not taken", () => {
  expect(lowestSlotOutside(new Set([0, 2]), 4)).toBe(1);
  expect(lowestSlotOutside(new Set([0, 1]), 2)).toBeUndefined();
});
