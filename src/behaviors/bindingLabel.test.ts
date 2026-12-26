import { describe, expect, it } from "vitest";
import { type KeyOutput, slotBinding } from "../dualFunction/model";
import {
  KEY_ACTIONS_ID,
  KEY_PRESS_ID,
  LAYER_TAP_ID,
  MOMENTARY_LAYER_ID,
} from "./behaviorIds";
import { bindingLabel } from "./bindingLabel";

const key = { name: "Key", hidUsage: { keyboardMax: 255, consumerMax: 4095 } };
const behaviors = {
  1: { id: 1, displayName: "Plain", metadata: [] },
  2: {
    id: 2,
    displayName: "Layer-Tap",
    metadata: [{ param1: [{ name: "Layer", layerId: {} }], param2: [key] }],
  },
  3: {
    id: 3,
    displayName: "Bluetooth",
    metadata: [
      { param1: [{ name: "Clear", constant: 0 }], param2: [] },
      {
        param1: [{ name: "Select", constant: 3 }],
        param2: [{ name: "Profile", range: { min: 0, max: 4 } }],
      },
    ],
  },
};
const layers = [
  { id: 0, name: "Base" },
  { id: 5, name: "Nav" },
];

const label = (behaviorId: number, param1 = 0, param2 = 0) =>
  bindingLabel({ behaviorId, param1, param2 }, behaviors, layers);

describe("bindingLabel", () => {
  it("names layers, keys with their modifiers and settings", () => {
    expect(label(1)).toBe("Plain");
    expect(label(2, 5, 0x0a070004)).toBe("Layer-Tap Nav L Shift + L GUI + A");
    expect(label(3)).toBe("Bluetooth Clear");
    expect(label(3, 3, 2)).toBe("Bluetooth Select 2");
  });

  it("names a removed layer by its id, and still shows the key", () => {
    expect(label(2, 7, 0x070004)).toBe("Layer-Tap Removed layer 7 A");
  });

  it("tells when the firmware lacks the behavior", () => {
    expect(label(8)).toBe("Unknown output");
  });

  it.each([
    ["an empty slot", { slots: [undefined, undefined], refusedIds: [] }],
    ["slots that are not read", { slots: undefined, refusedIds: [] }],
    ["a firmware whose slots the app cannot read", undefined],
  ])("shows no slot number for %s", (_name, keys) => {
    const withSlots = {
      ...behaviors,
      [KEY_ACTIONS_ID]: {
        id: KEY_ACTIONS_ID,
        displayName: "Dual-function",
        metadata: [
          {
            param1: [{ name: "Slot", range: { min: 0, max: 79 } }],
            param2: [],
          },
        ],
      },
    };

    expect(bindingLabel(slotBinding(2), withSlots, layers, keys)).toBe(
      "Dual-function"
    );
  });

  it("names the tap and the hold of a dual-function output", () => {
    const real = {
      ...behaviors,
      [KEY_PRESS_ID]: {
        id: KEY_PRESS_ID,
        displayName: "Key Press",
        metadata: [{ param1: [key], param2: [] }],
      },
      [MOMENTARY_LAYER_ID]: {
        id: MOMENTARY_LAYER_ID,
        displayName: "Momentary Layer",
        metadata: [{ param1: [{ name: "Layer", layerId: {} }], param2: [] }],
      },
    };
    const inSlot = {
      tap: { behaviorId: KEY_PRESS_ID, param1: 0x02070004, param2: 0 },
      hold: { behaviorId: 3, param1: 3, param2: 2 },
    };
    const keys = { slots: [inSlot, undefined], refusedIds: [] };
    const dualLabel = (output: KeyOutput) =>
      bindingLabel(output, real, layers, keys);

    expect(
      dualLabel({ behaviorId: LAYER_TAP_ID, param1: 5, param2: 0x070004 })
    ).toBe("Tap A, hold Nav");
    expect(dualLabel(slotBinding(0))).toBe(
      "Tap L Shift + A, hold Bluetooth Select 2"
    );
    expect(dualLabel(inSlot)).toBe("Tap L Shift + A, hold Bluetooth Select 2");
  });
});
