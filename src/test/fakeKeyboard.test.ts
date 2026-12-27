import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BehaviorBinding } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  BackupReadStatus,
  ClearSlotResponse,
  type Combo,
  FeatureId,
  type HoldTapOptions,
  LedPreviewResponse,
  ReadSlotsStatus,
  RestoreStatus,
  type WriteSlotRequest,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  KEY_ACTIONS_ID,
  KEY_PRESS_ID,
  MOD_TAP_ID,
  MOMENTARY_LAYER_ID,
} from "../behaviors/behaviorIds";
import { USE_GLOBAL } from "../dualFunction/options";
import {
  defaultLedOptions,
  DUAL_FUNCTION_BEHAVIORS,
  FakeKeyboard,
  infoWithBackup,
  infoWithDualFunction,
  infoWithLed,
  KEYMAP_FILE_HOLD_TAP,
  LED_KEY_COUNT,
  PLAIN,
} from "./fakeKeyboard";

const {
  FEATURE_COMBOS: COMBOS,
  FEATURE_KEY_ACTIONS: ACTIONS,
  FEATURE_HOLD_TAP_GLOBAL: GLOBAL,
  FEATURE_HOLD_TAP_POSITIONS: POSITIONS,
  FEATURE_LED_COLORS: COLORS,
  FEATURE_LED_PALETTE: PALETTE,
  FEATURE_LED_OPTIONS: LED_OPTIONS,
} = FeatureId;

const action = (behaviorId: number, param1 = 0) => ({
  behaviorId,
  param1,
  param2: 0,
});
const plain = action(PLAIN);
const missing = action(0x1234, 1);
const otherMissing = action(0x1234, 2);

const global: HoldTapOptions = {
  mode: 0,
  chordalHold: 0,
  speculativeHold: 0,
  retroTapping: 0,
  holdMs: 200,
  quickTapMs: 0,
  priorIdleMs: 0,
  flowMs: 0,
};
const combo: Combo = {
  keyPositions: [0, 1],
  binding: plain,
  layerMask: 1,
  windowMs: 30,
  idleMs: 0,
  enabled: true,
  releaseOnLastKey: false,
};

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
type SlotRecord = Pick<
  Partial<WriteSlotRequest>,
  | "keyActions"
  | "holdTapOptions"
  | "combo"
  | "ledLayerColors"
  | "ledPalette"
  | "ledOptions"
>;
const writeRecord = async (
  feature: FeatureId,
  slot: number,
  record: SlotRecord
) =>
  (await send({ settings: { writeSlot: { feature, slot, ...record } } }))
    .settings?.writeSlot;
const writeOptions = (feature: FeatureId, options: HoldTapOptions, slot = 0) =>
  writeRecord(feature, slot, { holdTapOptions: options });
const backupRead = async (feature: FeatureId, slot: number, offset = 0) =>
  (await send({ settings: { backupRead: { feature, slot, offset } } })).settings
    ?.backupRead;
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
    expect(await isUnsaved()).toBe(false);
    await write(0, plain, action(KEY_PRESS_ID, 0x70004));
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
    [0x00070001, WriteSlotResponse.WRITE_OK],
    [0x00070097, WriteSlotResponse.WRITE_OK],
    [0x00070098, WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS],
    [0x000700df, WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS],
    [0x000700e0, WriteSlotResponse.WRITE_OK],
    [0x000700e7, WriteSlotResponse.WRITE_OK],
    [0x000700e8, WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS],
    [0x000700ff, WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS],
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

// These follow the snapshots of the firmware tests in app/tests/dual-function
describe("the slots of the fake keyboard", () => {
  beforeEach(() => {
    keyboard = new FakeKeyboard();
    keyboard.info = infoWithDualFunction();
    keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
  });

  it("refuse a write without a record of the feature before a wrong slot", async () => {
    const { WRITE_ERR_GENERIC } = WriteSlotResponse;

    expect(await writeRecord(ACTIONS, 99, {})).toBe(WRITE_ERR_GENERIC);
    expect(await writeOptions(ACTIONS, global)).toBe(WRITE_ERR_GENERIC);
    expect(
      await writeRecord(GLOBAL, 0, { keyActions: { tap: plain, hold: plain } })
    ).toBe(WRITE_ERR_GENERIC);
    expect(await writeOptions(COMBOS, global)).toBe(WRITE_ERR_GENERIC);
  });

  it("check the slot before the content, and the tap before the hold", async () => {
    const noKey = action(KEY_PRESS_ID);

    expect(await write(3, missing)).toBe(
      WriteSlotResponse.WRITE_ERR_INVALID_SLOT
    );
    expect(await write(0, noKey, missing)).toBe(
      WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS
    );
    expect(await write(0, missing, noKey)).toBe(
      WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR
    );
    expect(
      await writeRecord(ACTIONS, 0, {
        keyActions: { tap: missing, hold: undefined },
      })
    ).toBe(WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS);
  });

  it.each([
    ["Mod-Tap", MOD_TAP_ID],
    ["a hold-tap of the keymap file", KEYMAP_FILE_HOLD_TAP],
    ["another slot", KEY_ACTIONS_ID],
    ["an id above the range", 70000],
    ["an id below the range", -1],
  ])("refuse %s as a tap or hold", async (_, id) => {
    const { WRITE_ERR_INVALID_BEHAVIOR } = WriteSlotResponse;

    expect(await write(0, action(id))).toBe(WRITE_ERR_INVALID_BEHAVIOR);
    expect(await write(0, plain, action(id))).toBe(WRITE_ERR_INVALID_BEHAVIOR);
  });

  it("refuse an id outside the range also when it was loaded", async () => {
    keyboard.keyActions.set(0, { tap: action(70000), hold: plain });

    expect(await write(0, action(70000))).toBe(
      WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR
    );
  });

  it("report a wrong choice before a wrong time", async () => {
    const { WRITE_ERR_INVALID_PARAMETERS, WRITE_ERR_INVALID_TIMING } =
      WriteSlotResponse;

    expect(await writeOptions(GLOBAL, { ...global, holdMs: 0 })).toBe(
      WRITE_ERR_INVALID_TIMING
    );
    expect(await writeOptions(GLOBAL, { ...global, holdMs: 0xffff })).toBe(
      WRITE_ERR_INVALID_TIMING
    );
    expect(
      await writeOptions(POSITIONS, { ...USE_GLOBAL, holdMs: 65736 })
    ).toBe(WRITE_ERR_INVALID_TIMING);
    expect(await writeOptions(GLOBAL, { ...global, mode: 3, holdMs: 0 })).toBe(
      WRITE_ERR_INVALID_PARAMETERS
    );
    expect(
      await writeOptions(POSITIONS, {
        ...USE_GLOBAL,
        chordalHold: 2 as number,
        holdMs: 0,
      })
    ).toBe(WRITE_ERR_INVALID_PARAMETERS);
  });

  it("drop the flow term of a key position", async () => {
    const options = { ...USE_GLOBAL, holdMs: 300 };

    expect(await writeOptions(POSITIONS, { ...options, flowMs: 9999 }, 2)).toBe(
      WriteSlotResponse.WRITE_OK
    );

    const read = await send({
      settings: { readSlots: { feature: POSITIONS, start: 0, count: 5 } },
    });
    expect(read.settings?.readSlots?.slots).toEqual([
      { slot: 2, holdTapOptions: { ...options, flowMs: 0 } },
    ]);
  });

  it("have no change after an equal write or a clear of nothing", async () => {
    keyboard.holdTapGlobal = { ...global, holdMs: 300 };
    keyboard.holdTapPositions.set(1, { ...USE_GLOBAL, holdMs: 400 });
    keyboard.combos.set(0, combo);
    expect(await isUnsaved()).toBe(false);

    await writeOptions(GLOBAL, { ...global, holdMs: 300 });
    await writeOptions(POSITIONS, { ...USE_GLOBAL, holdMs: 400, flowMs: 7 }, 1);
    await writeOptions(POSITIONS, USE_GLOBAL, 2);
    await writeRecord(COMBOS, 0, { combo });
    await clear(POSITIONS, 3);
    await clear(COMBOS, 1);
    await clear(ACTIONS, 1);

    expect(await isUnsaved()).toBe(false);
  });

  it("have no change once new content is gone again", async () => {
    await writeOptions(GLOBAL, { ...global, holdMs: 300 });
    await writeOptions(POSITIONS, { ...USE_GLOBAL, holdMs: 400 }, 1);
    await writeRecord(COMBOS, 0, { combo });
    expect(await isUnsaved()).toBe(true);

    await clear(GLOBAL, 0);
    await clear(COMBOS, 0);
    expect(await isUnsaved()).toBe(true);
    await writeOptions(POSITIONS, USE_GLOBAL, 1);

    expect(await isUnsaved()).toBe(false);
  });

  it("have a change when stored content is gone", async () => {
    keyboard.holdTapGlobal = { ...global, holdMs: 300 };
    expect(await isUnsaved()).toBe(false);

    await clear(GLOBAL, 0);

    expect(await isUnsaved()).toBe(true);
  });

  it("tell the unsaved state only when it is new", async () => {
    const enqueue = vi.spyOn(keyboard.notifications, "enqueue");
    const told = () =>
      enqueue.mock.calls.map(([n]) => n.keymap.unsavedChangesStatusChanged);

    await write(0, plain);
    expect(told()).toEqual([]);

    await setKey(action(KEY_ACTIONS_ID, 0));
    await writeOptions(GLOBAL, { ...global, holdMs: 300 });
    expect(told()).toEqual([true]);

    await send({ core: { resetSettings: true } });
    await save();
    expect(told()).toEqual([true, false]);
  });

  it("tell the clean state after a save when the keyboard started with an unused slot", async () => {
    keyboard.keyActions.set(0, { tap: plain, hold: plain });
    const enqueue = vi.spyOn(keyboard.notifications, "enqueue");
    expect(await isUnsaved()).toBe(true);
    expect(enqueue).not.toHaveBeenCalled();

    await save();

    expect(enqueue.mock.calls).toEqual([
      [{ keymap: { unsavedChangesStatusChanged: false } }],
    ]);
  });

  it("refuse a write to an unreadable slot, also after a clear, a save and a discard", async () => {
    keyboard.stored[0].bindings[0] = action(KEY_ACTIONS_ID, 0);
    keyboard.keyActions.set(1, { tap: plain, hold: plain });
    keyboard.damageSlot(0);
    const { WRITE_ERR_GENERIC, WRITE_ERR_INVALID_BEHAVIOR, WRITE_OK } =
      WriteSlotResponse;

    expect(await write(0, plain)).toBe(WRITE_ERR_GENERIC);
    expect(await write(0, missing)).toBe(WRITE_ERR_INVALID_BEHAVIOR);
    expect(await clear(ACTIONS, 0)).toBe(ClearSlotResponse.CLEAR_OK);
    expect(await write(0, plain)).toBe(WRITE_ERR_GENERIC);
    expect(await isUnsaved()).toBe(false);

    await save();
    expect(await write(0, plain)).toBe(WRITE_ERR_GENERIC);
    await discard();
    expect(await write(0, plain)).toBe(WRITE_ERR_GENERIC);

    // The other slot can be cleared and written again
    expect(await clear(ACTIONS, 1)).toBe(ClearSlotResponse.CLEAR_OK);
    expect(await isUnsaved()).toBe(true);
    expect(await write(1, plain)).toBe(WRITE_OK);
  });

  it("have a backup of the global options only when they differ from the stock ones", async () => {
    expect(await backupRead(GLOBAL, 0)).toMatchObject({
      status: BackupReadStatus.BACKUP_READ_OK,
      totalSize: 0,
    });
    expect((await backupRead(GLOBAL, 0, 1))?.status).toBe(
      BackupReadStatus.BACKUP_READ_ERR_INVALID_OFFSET
    );

    await writeOptions(GLOBAL, { ...global, holdMs: 300 });
    expect((await backupRead(GLOBAL, 0))?.totalSize).toBeGreaterThan(0);
  });

  it.each<[string, Partial<Combo>, WriteSlotResponse]>([
    [
      "the keys before the output",
      { keyPositions: [0, 0], binding: missing },
      WriteSlotResponse.WRITE_ERR_INVALID_KEYS,
    ],
    [
      "the output before the layers",
      { binding: missing, layerMask: 0x100 },
      WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR,
    ],
    [
      "the layers before the times",
      { layerMask: 0x100, windowMs: 1 },
      WriteSlotResponse.WRITE_ERR_INVALID_LAYERS,
    ],
    ["the times", { idleMs: 901 }, WriteSlotResponse.WRITE_ERR_INVALID_TIMING],
  ])("check %s of a combo", async (_, changes, answer) => {
    expect(
      await writeRecord(COMBOS, 0, { combo: { ...combo, ...changes } })
    ).toBe(answer);
  });

  it.each<[string, FeatureId, number, () => void, () => void]>([
    [
      "a hold-tap in a slot",
      ACTIONS,
      1,
      () => {
        keyboard.stored[0].bindings[0] = action(KEY_ACTIONS_ID, 1);
        keyboard.keyActions.set(1, { tap: plain, hold: action(MOD_TAP_ID) });
      },
      () => keyboard.keyActions.clear(),
    ],
    [
      "options out of range",
      POSITIONS,
      2,
      () => keyboard.holdTapPositions.set(2, { ...USE_GLOBAL, holdMs: 1 }),
      () => keyboard.holdTapPositions.clear(),
    ],
  ])("refuse a restore of %s", async (_, feature, slot, fill, empty) => {
    fill();
    const data: number[] = [];
    let size = 1;
    while (data.length < size) {
      const part = (await backupRead(feature, slot, data.length))!;
      size = part.totalSize;
      data.push(...part.data);
    }
    empty();

    await send({ settings: { restoreBegin: true } });
    for (let offset = 0; offset < data.length; offset += 40) {
      await send({
        settings: {
          restoreWrite: {
            feature,
            slot,
            offset,
            data: Uint8Array.from(data.slice(offset, offset + 40)),
          },
        },
      });
    }
    const layerOrder = Uint8Array.of(0, 1);
    const end = await send({ settings: { restoreCommit: { layerOrder } } });

    expect(end.settings?.restoreCommit).toEqual({
      status: RestoreStatus.RESTORE_ERR_INVALID_RECORD,
      feature,
      slot,
    });
    expect(keyboard.keyActions.size + keyboard.holdTapPositions.size).toBe(0);
  });
});

describe("the LEDs of the fake keyboard", () => {
  const {
    WRITE_OK,
    WRITE_ERR_INVALID_KEYS,
    WRITE_ERR_INVALID_LAYERS,
    WRITE_ERR_INVALID_PARAMETERS,
    WRITE_ERR_INVALID_TIMING,
  } = WriteSlotResponse;
  const NO_COLORS = Array.from({ length: LED_KEY_COUNT }, () => 255);

  const colorsWith = (...first: number[]) => [
    ...first,
    ...NO_COLORS.slice(first.length),
  ];
  const paint = (layerId: number, colors: number[]) =>
    writeRecord(COLORS, layerId, {
      ledLayerColors: { colors: Uint8Array.from(colors) },
    });
  const read = async (feature: FeatureId, count = 1) =>
    (await send({ settings: { readSlots: { feature, start: 0, count } } }))
      .settings?.readSlots?.slots;

  beforeEach(() => {
    keyboard = new FakeKeyboard(LED_KEY_COUNT);
    keyboard.info = infoWithLed();
  });

  it("give the colours of the layers in use, and always a palette and options", async () => {
    await paint(1, colorsWith(3));

    expect(await read(COLORS, 8)).toEqual([
      { slot: 0, ledLayerColors: { colors: Uint8Array.from(NO_COLORS) } },
      { slot: 1, ledLayerColors: { colors: Uint8Array.from(colorsWith(3)) } },
    ]);
    expect((await read(PALETTE))?.[0].ledPalette?.rgb).toHaveLength(48);
    expect((await read(LED_OPTIONS))?.[0].ledOptions).toEqual(
      defaultLedOptions()
    );
  });

  it("refuse what the firmware refuses", async () => {
    expect(await paint(0, [1])).toBe(WRITE_ERR_INVALID_KEYS);
    expect(await paint(0, colorsWith(16))).toBe(WRITE_ERR_INVALID_PARAMETERS);
    expect(await paint(2, colorsWith(1))).toBe(WRITE_ERR_INVALID_LAYERS);
    expect(await paint(0, colorsWith(15))).toBe(WRITE_OK);

    expect(
      await writeRecord(PALETTE, 0, { ledPalette: { rgb: new Uint8Array(47) } })
    ).toBe(WRITE_ERR_INVALID_PARAMETERS);

    const ledOptions = defaultLedOptions();
    for (const [changes, status] of [
      [{ timeoutS: 4 }, WRITE_ERR_INVALID_TIMING],
      [{ timeoutS: 3601 }, WRITE_ERR_INVALID_TIMING],
      [{ timeoutS: 0 }, WRITE_OK],
      [{ digitPositions: [0, 1, 2] }, WRITE_ERR_INVALID_KEYS],
      [
        { digitPositions: [0, 0, 1, 2, 3, 4, 5, 6, 7, 8] },
        WRITE_ERR_INVALID_KEYS,
      ],
      [
        { digitPositions: [12, 0, 1, 2, 3, 4, 5, 6, 7, 8] },
        WRITE_ERR_INVALID_KEYS,
      ],
      [{ bothColor: 255 }, WRITE_ERR_INVALID_PARAMETERS],
      [{ backgroundColor: 16 }, WRITE_ERR_INVALID_PARAMETERS],
      [{ backgroundColor: 15 }, WRITE_OK],
    ] as const) {
      expect(
        await writeRecord(LED_OPTIONS, 0, {
          ledOptions: { ...ledOptions, ...changes } as typeof ledOptions,
        })
      ).toBe(status);
    }
  });

  it("are unsaved changes that a discard takes back", async () => {
    await paint(0, colorsWith(3));
    expect(await isUnsaved()).toBe(true);

    await paint(0, NO_COLORS);
    expect(await isUnsaved()).toBe(false);

    await paint(0, colorsWith(3));
    await save();
    await paint(0, colorsWith(5));
    await discard();
    expect(keyboard.ledColors.get(0)).toEqual(colorsWith(3));
  });

  it("keep the colours of a removed layer until a new one takes its id", async () => {
    await paint(1, colorsWith(3));
    await send({ keymap: { removeLayer: { layerIndex: 1 } } });
    await send({ keymap: { restoreLayer: { layerId: 1, atIndex: 1 } } });
    expect(keyboard.ledColors.get(1)).toEqual(colorsWith(3));

    await send({ keymap: { removeLayer: { layerIndex: 1 } } });
    await send({ keymap: { addLayer: {} } });
    expect(keyboard.order).toEqual([0, 1]);
    expect(keyboard.ledColors.has(1)).toBe(false);
  });

  it("have a backup only when they differ from the stock settings", async () => {
    for (const feature of [COLORS, PALETTE, LED_OPTIONS]) {
      expect((await backupRead(feature, 0))?.totalSize).toBe(0);
    }

    await paint(0, colorsWith(3));
    expect((await backupRead(COLORS, 0))?.totalSize).toBeGreaterThan(0);
  });

  it("show a layer until the app ends it or the keyboard locks", async () => {
    const preview = async (active: boolean, layerId: number) =>
      (await send({ settings: { ledPreview: { active, layerId } } })).settings
        ?.ledPreview;

    expect(await preview(true, 5)).toBe(
      LedPreviewResponse.LED_PREVIEW_ERR_INVALID_LAYER
    );
    expect(await preview(true, 1)).toBe(LedPreviewResponse.LED_PREVIEW_OK);
    expect(keyboard.previewLayer).toBe(1);
    await preview(false, 0);
    expect(keyboard.previewLayer).toBeUndefined();

    await preview(true, 0);
    keyboard.setLocked(true);
    expect(keyboard.previewLayer).toBeUndefined();
  });
});
