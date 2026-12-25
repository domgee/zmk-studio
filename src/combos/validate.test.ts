import { describe, expect, it } from "vitest";
import type { Combo } from "./model";
import { comboWarnings, hasValidOutput, type ComboCheck } from "./validate";

const behaviors = {
  1: { id: 1, displayName: "Plain", metadata: [] },
  2: {
    id: 2,
    displayName: "Layer",
    metadata: [{ param1: [{ name: "Layer", layerId: {} }], param2: [] }],
  },
  3: {
    id: 3,
    displayName: "Key Press",
    metadata: [
      {
        param1: [
          { name: "Key", hidUsage: { keyboardMax: 255, consumerMax: 4095 } },
        ],
        param2: [],
      },
    ],
  },
};
const layers = [
  { id: 0, name: "Base" },
  { id: 4, name: "Nav" },
];

const combo = (changes: Partial<Combo> = {}): Combo => ({
  keyPositions: [1, 2],
  binding: { behaviorId: 1, param1: 0, param2: 0 },
  layerMask: 0b1,
  windowMs: 50,
  idleMs: 0,
  releaseOnLastKey: false,
  enabled: true,
  ...changes,
});

const check = (changes: Partial<Combo>, other: Partial<ComboCheck> = {}) =>
  comboWarnings({
    slot: 0,
    combo: combo(changes),
    isDraft: false,
    combos: [],
    layers,
    behaviors,
    ...other,
  });

describe("comboWarnings", () => {
  it("has none for a combo that works", () => {
    expect(check({})).toEqual([]);
  });

  it("asks for a second key", () => {
    expect(check({ keyPositions: [1] })).toEqual([
      "A combo needs at least 2 keys. The keyboard still uses the last valid keys.",
    ]);
    expect(check({ keyPositions: [] }, { isDraft: true })).toEqual([
      "A combo needs at least 2 keys.",
    ]);
  });

  it("tells when no layer of the keymap is chosen", () => {
    const expected = ["This combo is on no layer, so it never fires."];

    expect(check({ layerMask: 0 })).toEqual(expected);
    // A layer that was removed
    expect(check({ layerMask: 0b10 })).toEqual(expected);
  });

  it("names an output the firmware lacks", () => {
    expect(
      check({ binding: { behaviorId: 0xab1, param1: 0, param2: 0 } })
    ).toEqual([
      "This firmware does not have this combo's output (behavior 0x0AB1). The combo is off until you choose another output.",
    ]);
  });

  describe("with another combo on the same keys", () => {
    const withOther = (changes: Partial<Combo>, own: Partial<Combo> = {}) =>
      check(
        { layerMask: 0b10001, ...own },
        { combos: [combo(), undefined, combo(changes)] }
      );

    it("names it and the first shared layer", () => {
      expect(withOther({ layerMask: 0b10000 })).toEqual([
        "Combo 3 has the same keys on layer Nav. The combo with the lower number wins.",
      ]);
    });

    it("is silent without a conflict", () => {
      expect(withOther({ enabled: false })).toEqual([]);
      expect(withOther({}, { enabled: false })).toEqual([]);
      expect(withOther({ layerMask: 0b10 })).toEqual([]);
      expect(withOther({ keyPositions: [1, 2, 3] })).toEqual([]);
      expect(withOther({ keyPositions: [1, 3] })).toEqual([]);
    });
  });
});

describe("hasValidOutput", () => {
  const isValid = (behaviorId: number, param1 = 0) =>
    hasValidOutput({ binding: { behaviorId, param1, param2: 0 } }, behaviors, [
      0, 4,
    ]);

  it("needs a known behavior with valid parameters", () => {
    expect(isValid(1)).toBe(true);
    expect(isValid(2, 4)).toBe(true);
    expect(isValid(3, 0x70004)).toBe(true);

    expect(isValid(9)).toBe(false);
    expect(isValid(2, 3)).toBe(false);
    expect(isValid(3)).toBe(false);
  });
});
