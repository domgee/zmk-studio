import { describe, expect, it } from "vitest";
import type {
  BehaviorBinding,
  Keymap,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { BehaviorMap } from "../device/useDeviceData";
import { losesLastUnlockKey } from "./unlockKey";

const behaviors: BehaviorMap = {
  1: { id: 1, displayName: "Key Press", metadata: [] },
  // The id differs per firmware, so only the name counts
  900: { id: 900, displayName: "Studio Unlock", metadata: [] },
};

const plain: BehaviorBinding = { behaviorId: 1, param1: 4, param2: 0 };
const unlock: BehaviorBinding = { behaviorId: 900, param1: 0, param2: 0 };

const keymapWith = (...layers: BehaviorBinding[][]): Keymap => ({
  layers: layers.map((bindings, i) => ({ id: i + 3, name: "", bindings })),
  availableLayers: 0,
  maxLayerNameLength: 20,
});

describe("losesLastUnlockKey", () => {
  const single = keymapWith([plain, plain], [plain, unlock]);

  it("warns when the only unlock key is replaced", () => {
    const change = { layerId: 4, keyPosition: 1, binding: plain };

    expect(losesLastUnlockKey(single, behaviors, change)).toBe(true);
  });

  it("warns when the layer with the only unlock keys is removed", () => {
    expect(losesLastUnlockKey(single, behaviors, { removedLayerId: 4 })).toBe(
      true
    );
    expect(
      losesLastUnlockKey(keymapWith([plain], [unlock, unlock]), behaviors, {
        removedLayerId: 4,
      })
    ).toBe(true);
  });

  it("does not warn when another unlock key stays", () => {
    const two = keymapWith([unlock, plain], [plain, unlock]);

    expect(
      losesLastUnlockKey(two, behaviors, {
        layerId: 4,
        keyPosition: 1,
        binding: plain,
      })
    ).toBe(false);
    expect(losesLastUnlockKey(two, behaviors, { removedLayerId: 4 })).toBe(
      false
    );
  });

  it("does not warn for other keys, the same behavior or a keymap without an unlock key", () => {
    expect(
      losesLastUnlockKey(single, behaviors, {
        layerId: 4,
        keyPosition: 0,
        binding: plain,
      })
    ).toBe(false);
    expect(
      losesLastUnlockKey(single, behaviors, {
        layerId: 4,
        keyPosition: 1,
        binding: unlock,
      })
    ).toBe(false);
    expect(
      losesLastUnlockKey(keymapWith([plain]), behaviors, { removedLayerId: 3 })
    ).toBe(false);
  });
});
