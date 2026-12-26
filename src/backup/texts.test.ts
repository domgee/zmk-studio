import { describe, expect, it } from "vitest";
import {
  FeatureId,
  RestoreStatus,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { restoreResultText } from "./texts";

describe("the text for a refused record", () => {
  it.each([
    [FeatureId.FEATURE_KEYMAP, "the keymap, slot 4"],
    [FeatureId.FEATURE_COMBOS, "the combos, slot 4"],
    [FeatureId.FEATURE_KEY_ACTIONS, "the dual-function keys"],
    [FeatureId.FEATURE_HOLD_TAP_GLOBAL, "the dual-function options"],
    [FeatureId.FEATURE_HOLD_TAP_POSITIONS, "the timing of key positions"],
  ])("names feature %i as %s", (feature, place) => {
    const status = RestoreStatus.RESTORE_ERR_INVALID_RECORD;

    expect(
      restoreResultText({ kind: "answered", status, feature, slot: 4 }, null)
    ).toBe(`The keyboard refused the backup (${place}). Nothing was changed.`);
  });
});
