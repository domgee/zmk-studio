import { beforeEach, describe, expect, it } from "vitest";
import type { BehaviorBinding } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  ClearSlotResponse,
  FeatureId,
  ReadSlotsStatus,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  KEY_ACTIONS_ID,
  KEY_PRESS_ID,
  MOMENTARY_LAYER_ID,
} from "../behaviors/behaviorIds";
import { USE_GLOBAL } from "../dualFunction/options";
import {
  DUAL_FUNCTION_BEHAVIORS,
  FakeKeyboard,
  infoWithBackup,
  infoWithDualFunction,
  PLAIN,
} from "./fakeKeyboard";

const {
  FEATURE_KEY_ACTIONS: ACTIONS,
  FEATURE_HOLD_TAP_GLOBAL: GLOBAL,
  FEATURE_HOLD_TAP_POSITIONS: POSITIONS,
} = FeatureId;

const action = (behaviorId: number, param1 = 0) => ({
  behaviorId,
  param1,
  param2: 0,
});
const plain = action(PLAIN);
const missing = action(0x1234, 1);
const otherMissing = action(0x1234, 2);

let keyboard: FakeKeyboard;

const send = (req: Parameters<FakeKeyboard["call"]>[1]) =>
  keyboard.call(keyboard.conn, req);
const write = async (slot: number, tap: BehaviorBinding, hold = plain) =>
  (
    await send({
      settings: {
        writeSlot: { feature: ACTIONS, slot, keyActions: { tap, hold } },
      },
    })
  ).settings?.writeSlot;
const clear = async (feature: FeatureId, slot: number) =>
  (await send({ settings: { clearSlot: { feature, slot } } })).settings
    ?.clearSlot;
const setKey = (binding: BehaviorBinding) =>
  send({
    keymap: { setLayerBinding: { layerId: 0, keyPosition: 0, binding } },
  });
const isUnsaved = async () =>
  (await send({ settings: { getInfo: true } })).settings?.getInfo?.unsaved;
const save = () => send({ keymap: { saveChanges: true } });
const discard = () => send({ keymap: { discardChanges: true } });

// Keep the fake in line with the firmware, since the tests of the app rely on it
describe("the taps and holds of the fake keyboard", () => {
  beforeEach(() => {
    keyboard = new FakeKeyboard();
    keyboard.info = infoWithDualFunction();
    keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
  });

  it("are an unsaved change only while something uses them", async () => {
    await write(0, plain);
    expect(await isUnsaved()).toBe(false);

    await setKey(action(KEY_ACTIONS_ID, 0));
    expect(await isUnsaved()).toBe(true);

    await save();
    expect(await isUnsaved()).toBe(false);

    await write(0, plain);
    expect(await isUnsaved()).toBe(true);
  });

  it("are no unsaved change once they are cleared again", async () => {
    keyboard.stored[0].bindings[0] = action(KEY_ACTIONS_ID, 0);
    await write(0, plain);
    expect(await isUnsaved()).toBe(true);

    await clear(ACTIONS, 0);
    expect(await isUnsaved()).toBe(false);

    // The change of the key stays
    await setKey(plain);
    await write(0, plain);
    await clear(ACTIONS, 0);
    expect(await isUnsaved()).toBe(true);
  });

  it.each([
    [0x000700ff, WriteSlotResponse.WRITE_OK],
    [0x02070004, WriteSlotResponse.WRITE_OK],
    [0x000c0fff, WriteSlotResponse.WRITE_OK],
    [0x00070100, WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS],
    [0x00070000, WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS],
    [0x000c1000, WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS],
    [0x00010006, WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS],
  ])(
    "with the usage %i of a key press get the answer %i",
    async (usage, answer) => {
      expect(await write(0, action(KEY_PRESS_ID, usage))).toBe(answer);
    }
  );

  it("are an unsaved change when storage holds them without a use", async () => {
    keyboard.keyActions.set(0, { tap: plain, hold: plain });
    expect(await isUnsaved()).toBe(true);

    await save();
    expect(await isUnsaved()).toBe(false);
    await discard();
    expect(keyboard.keyActions.size).toBe(0);
  });

  it("stay stored while a record is unreadable", async () => {
    keyboard.stored[0].bindings[0] = action(KEY_ACTIONS_ID, 0);
    keyboard.keyActions.set(0, { tap: plain, hold: plain });
    keyboard.info!.unreadableRecords = 1;

    await setKey(plain);
    await save();
    expect(await isUnsaved()).toBe(false);
    await discard();

    expect(keyboard.keyActions.get(0)).toEqual({ tap: plain, hold: plain });
  });

  it("take a missing behavior only as it was at the last load", async () => {
    keyboard.stored[0].bindings[0] = action(KEY_ACTIONS_ID, 0);
    keyboard.keyActions.set(0, { tap: missing, hold: plain });

    expect(await write(0, otherMissing)).toBe(
      WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR
    );
    await write(0, plain);
    // A read is no load
    await send({
      settings: { readSlots: { feature: ACTIONS, start: 0, count: 3 } },
    });
    expect(await write(0, missing)).toBe(WriteSlotResponse.WRITE_OK);

    await write(0, plain);
    await save();
    await discard();
    expect(await write(0, missing)).toBe(
      WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR
    );
  });

  it("are refused with a wrong parameter, slot or firmware", async () => {
    expect(await write(0, action(MOMENTARY_LAYER_ID, 99))).toBe(
      WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS
    );
    expect(await write(3, plain)).toBe(
      WriteSlotResponse.WRITE_ERR_INVALID_SLOT
    );
    expect(await clear(GLOBAL, 1)).toBe(
      ClearSlotResponse.CLEAR_ERR_INVALID_SLOT
    );

    keyboard.info = infoWithBackup();
    expect(await write(0, plain)).toBe(
      WriteSlotResponse.WRITE_ERR_INVALID_FEATURE
    );
    expect(await clear(ACTIONS, 0)).toBe(
      ClearSlotResponse.CLEAR_ERR_INVALID_FEATURE
    );
    const read = await send({
      settings: { readSlots: { feature: ACTIONS, start: 0, count: 1 } },
    });
    expect(read.settings?.readSlots?.status).toBe(
      ReadSlotsStatus.READ_ERR_INVALID_FEATURE
    );
  });

  it("have no own timing left after a write with only global values", async () => {
    keyboard.holdTapPositions.set(1, { ...USE_GLOBAL, holdMs: 300 });

    await send({
      settings: {
        writeSlot: { feature: POSITIONS, slot: 1, holdTapOptions: USE_GLOBAL },
      },
    });

    expect(keyboard.holdTapPositions.size).toBe(0);
  });
});
