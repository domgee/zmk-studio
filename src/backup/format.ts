import { fromHex, toHex } from "../misc/hex";
import { UserError } from "../rpc/errors";
import { isRecordIntact } from "./crc32";
import {
  DAMAGED_TEXT,
  localTime,
  NEWER_APP_TEXT,
  NOT_A_BACKUP_TEXT,
} from "./texts";

const FORMAT = "zmk-studio-backup";
const VERSION = 1;

// The firmware's layer order always has this size. Unused entries hold NO_LAYER
const ORDER_BYTES = 32;
const NO_LAYER = 0xff;

const REASONS = ["manual", "before-update"] as const;
export type BackupReason = (typeof REASONS)[number];

export interface BackupFeature {
  id: number;
  formatVersion: number;
  slotCount: number;
  // By slot, as the firmware gave them with their CRC. A slot without a record gets its default in a restore
  records: Map<number, Uint8Array>;
}

export interface Backup {
  createdAt: Date;
  reason: BackupReason;
  // False when the keyboard could not read all of its saved settings
  complete: boolean;
  unsavedChanges: boolean;
  appVersion: string;
  keyboard: { name: string; serial: string; board: string };
  firmware: { buildId: string; builtAt: number; variant: string };
  layerCount: number;
  layerOrder: number[];
  features: BackupFeature[];
  // The names of the behaviors that the keys and combos use, by id
  behaviors: Map<number, string>;
  summary: { layers: string[]; combos: number };
}

export function layerOrderToBytes(layerOrder: number[]): Uint8Array {
  const bytes = new Uint8Array(ORDER_BYTES).fill(NO_LAYER);
  bytes.set(layerOrder);
  return bytes;
}

export function layerOrderFromBytes(bytes: Uint8Array): number[] {
  const end = bytes.indexOf(NO_LAYER);
  return Array.from(end === -1 ? bytes : bytes.subarray(0, end));
}

const sortedFeatures = (features: BackupFeature[]) =>
  [...features].sort((a, b) => a.id - b.id);

const sortedRecords = ({ records }: BackupFeature) =>
  [...records].sort(([a], [b]) => a - b);

// Get the SHA-256 over what a restore sends and what tells which keyboard the backup belongs to
export async function checksum({
  complete,
  keyboard,
  layerOrder,
  features,
}: Pick<
  Backup,
  "complete" | "keyboard" | "layerOrder" | "features"
>): Promise<string> {
  const records = sortedFeatures(features).flatMap((feature) =>
    sortedRecords(feature).map(
      ([slot, record]) =>
        `${feature.id}:${feature.formatVersion}:${slot}=${toHex(record)}`
    )
  );
  const text = [
    `${FORMAT} ${VERSION}`,
    `board=${keyboard.board}`,
    `serial=${keyboard.serial}`,
    `complete=${complete}`,
    `order=${toHex(layerOrderToBytes(layerOrder))}`,
    ...records,
  ].join("\n");

  const hash = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text)
  );
  return toHex(new Uint8Array(hash));
}

// Get the content of a backup file
export async function buildBackup(backup: Backup): Promise<string> {
  const { createdAt, keyboard, firmware, features, behaviors } = backup;

  const file = {
    format: FORMAT,
    version: VERSION,
    created_at: createdAt.toISOString().replace(/\.\d+Z$/, "Z"),
    reason: backup.reason,
    complete: backup.complete,
    unsaved_changes: backup.unsavedChanges,
    app: { version: backup.appVersion },
    keyboard: {
      name: keyboard.name,
      serial: keyboard.serial,
      board: keyboard.board,
    },
    firmware: {
      build_id: firmware.buildId,
      built_at: firmware.builtAt,
      variant: firmware.variant,
    },
    limits: { layer_count: backup.layerCount },
    layer_order: backup.layerOrder,
    features: sortedFeatures(features).map((feature) => ({
      id: feature.id,
      format_version: feature.formatVersion,
      slot_count: feature.slotCount,
      records: Object.fromEntries(
        sortedRecords(feature).map(([slot, record]) => [slot, toHex(record)])
      ),
    })),
    behaviors: Object.fromEntries([...behaviors].sort(([a], [b]) => a - b)),
    summary: backup.summary,
    sha256: await checksum(backup),
  };

  return `${JSON.stringify(file, null, 2)}\n`;
}

// Get the name of a backup file without its extension
export function backupName({
  createdAt,
  keyboard,
  reason,
}: Pick<Backup, "createdAt" | "keyboard" | "reason">): string {
  const { day, time } = localTime(createdAt);
  const suffix = reason === "before-update" ? " before update" : "";

  return `${keyboard.name} ${day} ${time.join(".")}${suffix}`;
}

const damaged = () => new UserError(DAMAGED_TEXT);

type JsonObject = Record<string, unknown>;

const isObject = (value: unknown): value is JsonObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function asObject(value: unknown): JsonObject {
  if (!isObject(value)) {
    throw damaged();
  }

  return value;
}

function asArray(value: unknown): unknown[] {
  if (!Array.isArray(value)) {
    throw damaged();
  }

  return value;
}

function asString(value: unknown): string {
  if (typeof value !== "string") {
    throw damaged();
  }

  return value;
}

function asBoolean(value: unknown): boolean {
  if (typeof value !== "boolean") {
    throw damaged();
  }

  return value;
}

function asCount(value: unknown): number {
  if (!Number.isSafeInteger(value) || (value as number) < 0) {
    throw damaged();
  }

  return value as number;
}

// Get the entries of an object whose keys are numbers, such as slots
const numberedEntries = (value: unknown): [number, unknown][] =>
  Object.entries(asObject(value)).map(([key, entry]) => {
    if (!/^(0|[1-9]\d*)$/.test(key)) {
      throw damaged();
    }

    return [asCount(Number(key)), entry];
  });

function parseDate(value: unknown): Date {
  const date = new Date(asString(value));
  if (Number.isNaN(date.getTime())) {
    throw damaged();
  }

  return date;
}

function parseReason(value: unknown): BackupReason {
  const reason = REASONS.find((r) => r === value);
  if (!reason) {
    throw damaged();
  }

  return reason;
}

function parseLayerOrder(value: unknown): number[] {
  const order = asArray(value).map(asCount);
  if (order.length > ORDER_BYTES || order.some((id) => id >= NO_LAYER)) {
    throw damaged();
  }

  return order;
}

function parseRecord(value: unknown): Uint8Array {
  const record = fromHex(asString(value));
  if (!record || !isRecordIntact(record)) {
    throw damaged();
  }

  return record;
}

function parseFeature(value: unknown): BackupFeature {
  const feature = asObject(value);

  return {
    id: asCount(feature.id),
    formatVersion: asCount(feature.format_version),
    slotCount: asCount(feature.slot_count),
    records: new Map(
      numberedEntries(feature.records).map(([slot, record]) => [
        slot,
        parseRecord(record),
      ])
    ),
  };
}

function parseFile(text: string): JsonObject {
  let file: unknown;
  try {
    file = JSON.parse(text);
  } catch {
    throw new UserError(NOT_A_BACKUP_TEXT);
  }

  if (!isObject(file) || file.format !== FORMAT) {
    throw new UserError(NOT_A_BACKUP_TEXT);
  }

  return file;
}

// Read the content of a backup file. It throws a text for the user when the file cannot be used
export async function parseBackup(text: string): Promise<Backup> {
  const file = parseFile(text);

  // Check this first, since a newer version can have another content
  const version = asCount(file.version);
  if (version > VERSION) {
    throw new UserError(NEWER_APP_TEXT);
  }

  if (version !== VERSION) {
    throw damaged();
  }

  const app = asObject(file.app);
  const keyboard = asObject(file.keyboard);
  const firmware = asObject(file.firmware);
  const limits = asObject(file.limits);
  const summary = asObject(file.summary);

  const backup: Backup = {
    createdAt: parseDate(file.created_at),
    reason: parseReason(file.reason),
    complete: asBoolean(file.complete),
    unsavedChanges: asBoolean(file.unsaved_changes),
    appVersion: asString(app.version),
    keyboard: {
      name: asString(keyboard.name),
      serial: asString(keyboard.serial),
      board: asString(keyboard.board),
    },
    firmware: {
      buildId: asString(firmware.build_id),
      builtAt: asCount(firmware.built_at),
      variant: asString(firmware.variant),
    },
    layerCount: asCount(limits.layer_count),
    layerOrder: parseLayerOrder(file.layer_order),
    features: asArray(file.features).map(parseFeature),
    behaviors: new Map(
      numberedEntries(file.behaviors).map(([id, name]) => [id, asString(name)])
    ),
    summary: {
      layers: asArray(summary.layers).map(asString),
      combos: asCount(summary.combos),
    },
  };

  if (file.sha256 !== (await checksum(backup))) {
    throw damaged();
  }

  return backup;
}
