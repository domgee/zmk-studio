import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ErrorConditions,
  MetaError,
  RpcTimeoutError,
} from "@zmkfirmware/zmk-studio-ts-client";
import {
  type FeatureId,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { KEY_ACTIONS_ID, KEY_PRESS_ID } from "../behaviors/behaviorIds";
import { slotBinding } from "../dualFunction/model";
import {
  DUAL_FUNCTION_BEHAVIORS,
  FakeKeyboard,
  infoWithBackup,
  infoWithDualFunction,
  KEYMAP_FILE_HOLD_TAP,
  PLAIN,
  UNLOCK,
} from "../test/fakeKeyboard";

const call_rpc = vi.hoisted(() => vi.fn());
vi.mock("../rpc/logging", () => ({ call_rpc }));

import { isRecordIntact } from "./crc32";
import { readBackup } from "./readBackup";
import { BACKUP_NEEDS_FIRMWARE_TEXT, READ_FAILED_TEXT } from "./texts";

const about = {
  createdAt: new Date("2026-12-26T13:05:09Z"),
  reason: "manual",
  appVersion: "1.0.0",
} as const;

let keyboard: FakeKeyboard;

const read = () => readBackup(keyboard.conn, about);

const recordReads = () =>
  keyboard.requests.flatMap(({ settings }) => settings?.backupRead ?? []);

describe("readBackup", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});

    keyboard = new FakeKeyboard();
    keyboard.info = infoWithBackup();
    keyboard.order = [2, 0];
    keyboard.combos.set(3, {
      keyPositions: [0, 1],
      binding: { behaviorId: UNLOCK, param1: 0, param2: 0 },
      layerMask: 1,
      windowMs: 50,
      idleMs: 0,
      releaseOnLastKey: false,
      enabled: true,
    });
    call_rpc.mockReset();
    call_rpc.mockImplementation(keyboard.call);
  });

  it("sends no further request after it is aborted, whichever one runs", async () => {
    await read();
    const total = keyboard.requests.length;

    for (let sent = 1; sent < total; sent++) {
      keyboard.requests.length = 0;
      const abort = new AbortController();
      call_rpc.mockImplementation((conn, req) => {
        const answer = keyboard.call(conn, req);
        if (call_rpc.mock.calls.length === sent) {
          abort.abort();
        }

        return answer;
      });
      call_rpc.mockClear();

      await expect(
        readBackup(keyboard.conn, about, abort.signal)
      ).rejects.toThrow("The backup was cancelled");
      expect(call_rpc).toHaveBeenCalledTimes(sent);
    }
  });

  it("reads everything a restore and the file need", async () => {
    const backup = await read();

    expect(backup).toEqual({
      ...about,
      complete: true,
      unsavedChanges: false,
      keyboard: { name: "Keyboard", serial: "a1b2c3d4", board: "testboard" },
      firmware: {
        buildId: "11111111.22222222.33333333",
        builtAt: 1700000000,
        variant: "studio",
      },
      layerCount: 8,
      layerOrder: [2, 0],
      features: [
        { id: 1, formatVersion: 1, slotCount: 8, records: expect.any(Map) },
        { id: 2, formatVersion: 1, slotCount: 4, records: expect.any(Map) },
      ],
      behaviors: new Map([
        [PLAIN, "Plain"],
        [UNLOCK, "Studio Unlock"],
      ]),
      summary: { layers: ["L2", "L0"], combos: 1 },
    });

    const [layers, combos] = backup.features.map((f) => f.records);
    expect([...layers.keys()]).toEqual([0, 2]);
    expect([...combos.keys()]).toEqual([3]);
    expect([...layers.values(), ...combos.values()].every(isRecordIntact)).toBe(
      true
    );
  });

  it("names the behaviors in the taps and holds that a key or a combo uses", async () => {
    const press = { behaviorId: KEY_PRESS_ID, param1: 0x70004, param2: 0 };
    const other = { behaviorId: KEYMAP_FILE_HOLD_TAP, param1: 0, param2: 0 };
    keyboard.info = infoWithDualFunction();
    keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
    keyboard.combos.get(3)!.binding = slotBinding(1);
    keyboard.keyActions.set(1, {
      tap: press,
      hold: { behaviorId: PLAIN, param1: 0, param2: 0 },
    });
    // Nothing refers to this one
    keyboard.keyActions.set(2, { tap: other, hold: other });
    keyboard.order = [2];
    keyboard.stored[2].bindings = keyboard.stored[2].bindings.map(() => ({
      behaviorId: UNLOCK,
      param1: 0,
      param2: 0,
    }));

    const { behaviors, features } = await read();

    expect(behaviors).toEqual(
      new Map([
        [UNLOCK, "Studio Unlock"],
        [KEY_ACTIONS_ID, "Dual-function"],
        [KEY_PRESS_ID, "Key Press"],
        [PLAIN, "Plain"],
      ])
    );
    expect(features.map(({ id }) => id)).toEqual([1, 2, 3, 4, 5]);
    expect([...features[2].records.keys()]).toEqual([1]);
  });

  it("names the taps and holds that the keyboard keeps for an unreadable layer", async () => {
    keyboard.info = infoWithDualFunction();
    keyboard.info.unreadableRecords = 1;
    keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
    const tap = { behaviorId: KEY_PRESS_ID, param1: 0x70004, param2: 0 };
    const hold = { behaviorId: 0x1234, param1: 0, param2: 0 };
    // No layer or combo that can be read refers to this one
    keyboard.keyActions.set(1, { tap, hold });

    const { behaviors, features } = await read();

    expect([...features[2].records.keys()]).toEqual([1]);
    expect(behaviors.get(KEY_PRESS_ID)).toBe("Key Press");
    expect(behaviors.get(0x1234)).toBe("unknown behaviour 4660");
  });

  it("reads every slot, and a long record in parts", async () => {
    const { features } = await read();

    const record = features[0].records.get(0)!;
    expect(record.length).toBeGreaterThan(80);
    expect(
      recordReads()
        .filter((r) => r.feature === 1 && r.slot === 0)
        .map((r) => r.offset)
    ).toEqual(
      Array.from({ length: Math.ceil(record.length / 40) }, (_, i) => i * 40)
    );
    expect(
      recordReads()
        .filter((r) => r.offset === 0)
        .map((r) => `${r.feature}:${r.slot}`)
    ).toEqual([
      ...Array.from({ length: 8 }, (_, slot) => `1:${slot}`),
      ...Array.from({ length: 4 }, (_, slot) => `2:${slot}`),
    ]);
  });

  it("covers a feature that the app does not know", async () => {
    keyboard.info!.features.push({
      id: 9 as FeatureId,
      formatVersion: 2,
      slotCount: 1,
    });

    const { features } = await read();

    expect(features[2]).toEqual({
      id: 9,
      formatVersion: 2,
      slotCount: 1,
      records: new Map(),
    });
  });

  it("reads a record again when its CRC does not match", async () => {
    keyboard.damagedReads = 1;

    const { features } = await read();

    expect(isRecordIntact(features[0].records.get(0)!)).toBe(true);
    expect(
      recordReads().filter(
        (r) => r.feature === 1 && r.slot === 0 && r.offset === 0
      )
    ).toHaveLength(2);
  });

  it("gives up when the CRC does not match again", async () => {
    keyboard.damagedReads = Infinity;

    await expect(read()).rejects.toThrow(READ_FAILED_TEXT);
  });

  it("notes unsaved changes", async () => {
    keyboard.unsaved = true;

    expect((await read()).unsavedChanges).toBe(true);
  });

  it.each([
    ["the storage is broken", { storageState: StorageState.STORAGE_CORRUPT }],
    ["records are unreadable", { unreadableRecords: 1 }],
  ])("is incomplete when %s", async (_name, state) => {
    Object.assign(keyboard.info!, state);

    expect((await read()).complete).toBe(false);
  });

  it("is incomplete when the storage breaks meanwhile", async () => {
    call_rpc.mockImplementation((conn, req) => {
      if (req.settings?.backupReadOrder) {
        keyboard.info!.storageState = StorageState.STORAGE_CORRUPT;
      }

      return keyboard.call(conn, req);
    });

    expect((await read()).complete).toBe(false);
  });

  it("keeps a behavior that the firmware lacks", async () => {
    keyboard.stored[0].bindings[0].behaviorId = 77;
    call_rpc.mockImplementation((conn, req) =>
      req.behaviors?.getBehaviorDetails?.behaviorId === 77
        ? Promise.reject(new MetaError(ErrorConditions.GENERIC))
        : keyboard.call(conn, req)
    );

    expect((await read()).behaviors.get(77)).toBe("unknown behaviour 77");
  });

  it.each([
    ["without the settings service", () => (keyboard.info = null)],
    [
      "of release 1, which reports no chunk size",
      () => (keyboard.info!.limits!.recordChunkBytes = 0),
    ],
    ["without a board id", () => (keyboard.info!.firmware = undefined)],
  ])("refuses a firmware %s", async (_name, prepare) => {
    prepare();

    await expect(read()).rejects.toThrow(BACKUP_NEEDS_FIRMWARE_TEXT);
    expect(recordReads()).toEqual([]);
  });

  it("tells that the settings could not be read when a request fails", async () => {
    call_rpc.mockImplementation((conn, req) =>
      req.keymap
        ? Promise.reject(new MetaError(ErrorConditions.GENERIC))
        : keyboard.call(conn, req)
    );

    await expect(read()).rejects.toThrow(READ_FAILED_TEXT);
  });

  it("passes on a lock and a lost connection, which have texts of their own", async () => {
    keyboard.locked = true;
    await expect(read()).rejects.toEqual(
      new MetaError(ErrorConditions.UNLOCK_REQUIRED)
    );

    const timeout = new RpcTimeoutError(10);
    call_rpc.mockRejectedValue(timeout);
    await expect(read()).rejects.toBe(timeout);
  });
});
