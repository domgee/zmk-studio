import { describe, expect, it } from "vitest";
import {
  Combo as ComboMessage,
  FeatureId,
  Limits,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  hasLayer,
  layerBit,
  layersToMask,
  lowestFreeSlot,
  newCombo,
  removedLayerIds,
  setLayer,
  toComboSlots,
  toRequest,
  type Combo,
} from "./model";

const combo: Combo = {
  keyPositions: [2, 7],
  binding: { behaviorId: 9, param1: 1, param2: 2 },
  layerMask: 5,
  windowMs: 40,
  idleMs: 0,
  releaseOnLastKey: true,
  enabled: false,
};

const limits = Limits.fromPartial({
  comboWindowMinMs: 1,
  comboWindowMaxMs: 500,
  comboIdleMaxMs: 1000,
});

const behavior = (id: number, displayName: string) => ({
  [id]: { id, displayName, metadata: [] },
});

describe("the message mapping", () => {
  it("puts the used slots in place, with the keys in order", () => {
    const slots = [{ slot: 2, combo: { ...combo, keyPositions: [7, 2] } }];

    expect(toComboSlots(slots, 4)).toEqual([
      undefined,
      undefined,
      combo,
      undefined,
    ]);
  });

  it("takes an output with only zeros, and leaves out slots it does not know", () => {
    const partial = ComboMessage.fromPartial({ keyPositions: [0, 1] });

    const combos = toComboSlots(
      [{ slot: 0, combo: partial }, { slot: 1 }, { slot: 2, combo }],
      2
    );

    expect(combos).toHaveLength(2);
    expect(combos[0]?.binding).toEqual({ behaviorId: 0, param1: 0, param2: 0 });
    expect(combos[1]).toBeUndefined();
  });

  it("writes a combo and clears a slot without one", () => {
    const feature = FeatureId.FEATURE_COMBOS;

    expect(toRequest(3, combo)).toEqual({ writeSlot: { feature, slot: 3, combo } });
    expect(toRequest(3, undefined)).toEqual({ clearSlot: { feature, slot: 3 } });
  });
});

describe("newCombo", () => {
  it("has the defaults and works on the layer in view", () => {
    const behaviors = { ...behavior(4, "Other"), ...behavior(6, "Key Press") };

    expect(newCombo(3, behaviors, limits)).toEqual({
      keyPositions: [],
      binding: { behaviorId: 6, param1: 0, param2: 0 },
      layerMask: 0b1000,
      windowMs: 50,
      idleMs: 100,
      releaseOnLastKey: false,
      enabled: true,
    });
  });

  it("stays within the limits of the keyboard", () => {
    const narrow = { ...limits, comboWindowMaxMs: 30, comboIdleMaxMs: 80 };

    expect(newCombo(0, behavior(4, "Other"), narrow)).toMatchObject({
      windowMs: 30,
      idleMs: 80,
      binding: { behaviorId: 4 },
    });
  });
});

describe("the layer mask", () => {
  it("has one unsigned bit per layer id", () => {
    expect(layerBit(31)).toBe(0x80000000);
    expect(layersToMask([0, 31])).toBe(0x80000001);
    expect(setLayer(0x80000001, 0, false)).toBe(0x80000000);
    expect(setLayer(0, 31, true)).toBe(0x80000000);
    expect(setLayer(0x80000000, 31, true)).toBe(0x80000000);
    expect(hasLayer(0x80000000, 31)).toBe(true);
    expect(hasLayer(0x80000000, 30)).toBe(false);
  });

  it("tells the layers that are not in the keymap", () => {
    expect(removedLayerIds(0b1011, [0, 2, 3])).toEqual([1]);
  });
});

describe("lowestFreeSlot", () => {
  it("finds the first gap, or nothing when all slots are used", () => {
    expect(lowestFreeSlot([combo, undefined, combo, undefined])).toBe(1);
    expect(lowestFreeSlot([combo, combo])).toBeUndefined();
  });
});
