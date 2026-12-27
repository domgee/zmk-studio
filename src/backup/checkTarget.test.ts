import { beforeEach, describe, expect, it } from "vitest";
import {
  type Info,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { UserError } from "../rpc/errors";
import {
  infoWithBackup,
  infoWithDualFunction,
  infoWithLed,
} from "../test/fakeKeyboard";
import { checkTarget, type RestoreTarget } from "./checkTarget";
import type { Backup } from "./format";
import { restoreQuestionText } from "./texts";

const RESTART =
  "Restart the keyboard first, and clear the storage with Restore Stock Settings only if that does not help.";

let backup: Backup;
let info: Info;
let target: RestoreTarget;

describe("checkTarget", () => {
  beforeEach(() => {
    backup = {
      createdAt: new Date(2026, 11, 26, 13, 5, 9),
      reason: "manual",
      complete: true,
      unsavedChanges: false,
      appVersion: "1.0.0",
      keyboard: { name: "Test", serial: "a1b2c3d4", board: "testboard" },
      firmware: { buildId: "1.2.3", builtAt: 1, variant: "studio" },
      layerCount: 8,
      layerOrder: [0, 7],
      features: [
        {
          id: 1,
          formatVersion: 1,
          slotCount: 8,
          records: new Map([[7, new Uint8Array()]]),
        },
        {
          id: 2,
          formatVersion: 1,
          slotCount: 4,
          records: new Map([[3, new Uint8Array()]]),
        },
      ],
      behaviors: new Map([[1, "Plain"]]),
      summary: { layers: ["Base", "Lower"], combos: 1 },
    };
    info = infoWithBackup();
    target = { info, serial: "a1b2c3d4", behaviorIds: [1, 2] };
  });

  it("accepts a backup of the same keyboard without a remark", () => {
    expect(checkTarget(backup, target)).toEqual({
      warnings: [],
      chunkBytes: 40,
    });
  });

  it("accepts a backup of a firmware with less room", () => {
    backup.layerCount = 6;
    backup.layerOrder = [0];
    backup.features.pop();
    info.features[0].formatVersion = 2;

    expect(checkTarget(backup, target).warnings).toEqual([]);
  });

  it.each<[string, () => void, string]>([
    [
      "a firmware without the settings service",
      () => (target.info = null),
      "This firmware cannot restore a backup. Update the firmware first.",
    ],
    [
      "a firmware without restore",
      () => {
        info.limits!.recordChunkBytes = 0;
        // Release 1 does not tell its board either
        info.firmware = undefined;
      },
      "This firmware cannot restore a backup. Update the firmware first.",
    ],
    [
      "a firmware without a board id, also for a backup without one",
      () => {
        info.firmware!.board = "";
        backup.keyboard.board = "";
      },
      "This firmware cannot restore a backup. Update the firmware first.",
    ],
    [
      "a backup without a board id",
      () => (backup.keyboard.board = ""),
      "This backup is for another keyboard model (unknown).",
    ],
    [
      "a backup of another board",
      () => (backup.keyboard.board = "other"),
      "This backup is for another keyboard model (other).",
    ],
    [
      "a storage that cannot be opened",
      () => (info.storageState = StorageState.STORAGE_MOUNT_FAILED),
      `The keyboard's settings storage cannot be used (it could not be opened), so a restore is not possible. ${RESTART}`,
    ],
    [
      "a storage of a newer firmware",
      () => (info.storageState = StorageState.STORAGE_NEWER_FORMAT),
      "The keyboard's settings storage cannot be used (it was written by a newer firmware), so a restore is not possible. Install the newer firmware again to use the saved settings, or clear the storage with Restore Stock Settings.",
    ],
    [
      "a damaged storage",
      () => (info.storageState = StorageState.STORAGE_CORRUPT),
      `The keyboard's settings storage cannot be used (it is damaged), so a restore is not possible. ${RESTART}`,
    ],
    [
      "a storage without a readable marker",
      () => (info.storageState = StorageState.STORAGE_MARKER_UNREADABLE),
      `The keyboard's settings storage cannot be used (its factory reset marker could not be read or written), so a restore is not possible. ${RESTART}`,
    ],
    [
      "unreadable records",
      () => (info.unreadableRecords = 1),
      "Some saved settings on the keyboard could not be read, so a restore is not possible. Install the firmware that saved them again, or clear the storage with Restore Stock Settings, which deletes them.",
    ],
    [
      "a feature the firmware lacks",
      () => info.features.pop(),
      "This backup needs newer firmware (the combos). Update the firmware first.",
    ],
    [
      "dual-function keys on a firmware without them",
      () =>
        backup.features.push(
          ...infoWithDualFunction()
            .features.slice(2)
            .map((feature) => ({ ...feature, records: new Map() }))
        ),
      "This backup needs newer firmware (the dual-function keys). Update the firmware first.",
    ],
    [
      "a feature that the app does not know either",
      () =>
        backup.features.push({
          id: 9,
          formatVersion: 1,
          slotCount: 1,
          records: new Map(),
        }),
      "This backup needs newer firmware (feature 9). Update the firmware first.",
    ],
    [
      "a newer record format",
      () => (backup.features[0].formatVersion = 2),
      "This backup needs newer firmware (a newer format of the keymap). Update the firmware first.",
    ],
    [
      "a slot the firmware has no room for",
      () => (info.features[1].slotCount = 3),
      "This backup needs newer firmware (more room for the combos). Update the firmware first.",
    ],
    [
      "a layer id the firmware has no room for",
      () => (backup.layerOrder = [0, 8]),
      "This backup needs newer firmware (9 layers). Update the firmware first.",
    ],
    [
      "a backup of a firmware with more layers",
      () => (backup.layerCount = 10),
      "This backup needs newer firmware (10 layers). Update the firmware first.",
    ],
  ])("refuses %s", (_name, prepare, text) => {
    prepare();

    expect(() => checkTarget(backup, target)).toThrow(new UserError(text));
  });

  it.each<[string, () => void, string]>([
    [
      "unsaved changes",
      () => (info.unsaved = true),
      "Your unsaved changes are lost, also when the keyboard cannot save the backup.",
    ],
    [
      "another keyboard of the model",
      () => (target.serial = "00000000"),
      "The backup comes from another keyboard of this model (Test, serial ending c3d4).",
    ],
    [
      "an incomplete backup",
      () => (backup.complete = false),
      "The backup is incomplete.",
    ],
    [
      "LED settings that the backup does not have",
      () => (target.info = infoWithLed()),
      "This backup has no LED settings. The LED colours, the palette, the turn-off time and the battery key settings return to their defaults.",
    ],
    [
      "behaviors the firmware lacks",
      () => backup.behaviors.set(8, "Macro").set(9, "Mod-Tap"),
      "These behaviours are not in this firmware, and their keys will do nothing: Macro, Mod-Tap.",
    ],
  ])("tells about %s", (_name, prepare, text) => {
    prepare();

    expect(checkTarget(backup, target).warnings).toEqual([text]);
  });

  describe("a backup with LED settings", () => {
    beforeEach(() => {
      backup.features.push(
        ...infoWithLed()
          .features.slice(2)
          .map((feature) => ({ ...feature, records: new Map() }))
      );
    });

    it("needs no remark on a keyboard with LED colours", () => {
      target.info = infoWithLed();

      expect(checkTarget(backup, target).warnings).toEqual([]);
    });

    it("is refused by a firmware without them", () => {
      target.info = infoWithDualFunction();

      expect(() => checkTarget(backup, target)).toThrow(
        new UserError(
          "This backup needs newer firmware (the LED colours). Update the firmware first."
        )
      );
    });

    it("says that it replaces them", () => {
      expect(restoreQuestionText(backup)).toContain(
        "It replaces all layers, layer names, combos, dual-function options and LED settings on the keyboard"
      );
    });
  });

  it("asks with what the backup holds", () => {
    expect(restoreQuestionText(backup)).toBe(
      "Backup of Test from 2026-12-26 13:05: 2 layers, 1 combo. It replaces all layers, layer names, combos and dual-function options on the keyboard and is saved at once. This cannot be undone."
    );
  });
});
