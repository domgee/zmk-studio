import { expect, it } from "vitest";
import {
  KEY_ACTIONS_ID,
  KEY_PRESS_ID,
  LAYER_TAP_ID,
  MOD_TAP_ID,
  MOMENTARY_LAYER_ID,
} from "./behaviorIds";

it("gives the behaviors the ids of the firmware", () => {
  expect(KEY_PRESS_ID).toBe(50397);
  expect(MOD_TAP_ID).toBe(11173);
  expect(LAYER_TAP_ID).toBe(21907);
  expect(MOMENTARY_LAYER_ID).toBe(54567);
  expect(KEY_ACTIONS_ID).toBe(56077);
});
