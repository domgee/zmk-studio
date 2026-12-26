import { describe, expect, it } from "vitest";
import { crc32 } from "./crc32";
import {
  type Backup,
  backupName,
  buildBackup,
  layerOrderFromBytes,
  layerOrderToBytes,
  parseBackup,
} from "./format";
import { DAMAGED_TEXT, NEWER_APP_TEXT, NOT_A_BACKUP_TEXT } from "./texts";

// Two bytes and their CRC, little-endian
const RECORD_A = "01029242ccb6";
const RECORD_B = "01030472cbc1";

function record(...content: number[]): Uint8Array {
  const bytes = new Uint8Array(content.length + 4);
  bytes.set(content);
  const crc = crc32(Uint8Array.from(content));
  new DataView(bytes.buffer).setUint32(content.length, crc, true);
  return bytes;
}

const backup = (): Backup => ({
  createdAt: new Date("2026-12-26T13:05:09Z"),
  reason: "manual",
  complete: true,
  unsavedChanges: false,
  appVersion: "1.0.0",
  keyboard: { name: "Test Left", serial: "a1b2c3d4", board: "test" },
  firmware: { buildId: "1.2.3", builtAt: 1798290000, variant: "studio" },
  layerCount: 12,
  layerOrder: [2, 0],
  // Not in order, which the file must not depend on
  features: [
    {
      id: 2,
      formatVersion: 3,
      slotCount: 4,
      records: new Map([[1, record(1, 3)]]),
    },
    {
      id: 1,
      formatVersion: 1,
      slotCount: 12,
      records: new Map([
        [10, record(1, 3)],
        [2, record(1, 2)],
      ]),
    },
  ],
  behaviors: new Map([[44203, "Key Press"]]),
  summary: { layers: ["Base", "Lower"], combos: 1 },
});

describe("crc32", () => {
  it("gives the check value of the standard", () => {
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
  });
});

describe("layer order", () => {
  it("fills the bytes of the firmware behind the last layer", () => {
    const bytes = layerOrderToBytes([3, 0]);

    expect(Array.from(bytes)).toEqual([3, 0, ...Array(30).fill(0xff)]);
    expect(layerOrderFromBytes(bytes)).toEqual([3, 0]);
  });

  it("can use every byte", () => {
    const order = Array.from({ length: 32 }, (_, i) => i);

    expect(layerOrderFromBytes(layerOrderToBytes(order))).toEqual(order);
  });
});

describe("a backup file", () => {
  it("has the content of format version 1", async () => {
    const file = JSON.parse(await buildBackup(backup()));

    expect(file).toEqual({
      format: "zmk-studio-backup",
      version: 1,
      created_at: "2026-12-26T13:05:09Z",
      reason: "manual",
      complete: true,
      unsaved_changes: false,
      app: { version: "1.0.0" },
      keyboard: { name: "Test Left", serial: "a1b2c3d4", board: "test" },
      firmware: { build_id: "1.2.3", built_at: 1798290000, variant: "studio" },
      limits: { layer_count: 12 },
      layer_order: [2, 0],
      features: [
        {
          id: 1,
          format_version: 1,
          slot_count: 12,
          records: { "2": RECORD_A, "10": RECORD_B },
        },
        { id: 2, format_version: 3, slot_count: 4, records: { "1": RECORD_B } },
      ],
      behaviors: { "44203": "Key Press" },
      summary: { layers: ["Base", "Lower"], combos: 1 },
      // SHA-256 of the lines that the format prescribes, computed outside the app
      sha256:
        "4928dc0981baa5a8e8cbc9a8964ff3474ea47128e2cc166ffcc1e7f897c3fb50",
    });
  });

  it("gives the same backup when it is read", async () => {
    const original = backup();

    const parsed = await parseBackup(await buildBackup(original));

    expect(parsed).toEqual({
      ...original,
      features: [original.features[1], original.features[0]],
    });
  });

  it("is named after the keyboard and the local time", () => {
    const createdAt = new Date(2026, 0, 2, 3, 4, 5);

    expect(backupName({ ...backup(), createdAt })).toBe(
      "Test Left 2026-01-02 03.04.05"
    );
    expect(
      backupName({ ...backup(), createdAt, reason: "before-update" })
    ).toBe("Test Left 2026-01-02 03.04.05 before update");
  });
});

describe("parseBackup refuses", () => {
  // Change the JSON of a good file
  const changed = async (change: (file: any) => void) => {
    const file = JSON.parse(await buildBackup(backup()));
    change(file);
    return JSON.stringify(file);
  };

  it.each([
    ["text that is no JSON", "not a backup"],
    ["an empty file", ""],
    ["JSON of another kind", '{ "format": "something-else", "version": 1 }'],
    ["JSON that is no object", "[]"],
  ])("%s", async (_name, text) => {
    await expect(parseBackup(text)).rejects.toThrow(NOT_A_BACKUP_TEXT);
  });

  it("a newer version, whatever else it holds", async () => {
    const text = '{ "format": "zmk-studio-backup", "version": 2 }';

    await expect(parseBackup(text)).rejects.toThrow(NEWER_APP_TEXT);
  });

  it.each<[string, (file: any) => void]>([
    // Keep the CRC of the record valid, so only the checksum can tell
    [
      "a changed record",
      (f) => (f.features[0].records["2"] = f.features[0].records["10"]),
    ],
    ["a record that moved", (f) => (f.features[0].records["3"] = RECORD_A)],
    ["a missing record", (f) => delete f.features[0].records["2"]],
    ["a changed record version", (f) => (f.features[0].format_version = 2)],
    ["a changed layer order", (f) => f.layer_order.reverse()],
    ["another board", (f) => (f.keyboard.board = "other")],
    ["another serial number", (f) => (f.keyboard.serial = "a1b2c3d5")],
    ["a changed mark for incomplete", (f) => (f.complete = false)],
    ["another checksum", (f) => (f.sha256 = "0".repeat(64))],
    ["a missing checksum", (f) => delete f.sha256],
    ["a record that is no hex", (f) => (f.features[0].records["2"] = "xy")],
    [
      "a slot that is no number",
      (f) => (f.features[0].records["a"] = RECORD_A),
    ],
    ["a layer id that is no number", (f) => (f.layer_order = ["0"])],
    ["a layer id that stands for no layer", (f) => (f.layer_order = [255])],
    [
      "more layers than the order holds",
      (f) => (f.layer_order = Array(33).fill(1)),
    ],
    ["a missing part", (f) => delete f.keyboard],
    ["a wrong date", (f) => (f.created_at = "yesterday")],
    ["version 0", (f) => (f.version = 0)],
  ])("%s", async (_name, change) => {
    await expect(parseBackup(await changed(change))).rejects.toThrow(
      DAMAGED_TEXT
    );
  });

  // Build the file from the wrong record, so its checksum is right
  it.each([
    ["with a wrong CRC", Uint8Array.of(1, 3, ...record(1, 2).slice(2))],
    ["without content", new Uint8Array()],
  ])("a record %s behind a right checksum", async (_name, wrong) => {
    const original = backup();
    original.features[0].records.set(1, wrong);

    await expect(parseBackup(await buildBackup(original))).rejects.toThrow(
      DAMAGED_TEXT
    );
  });
});
