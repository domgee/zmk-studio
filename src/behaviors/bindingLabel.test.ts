import { describe, expect, it } from "vitest";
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
});
