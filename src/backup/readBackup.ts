import {
  ErrorConditions,
  MetaError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import {
  BackupReadStatus,
  FeatureId,
  type Info,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { readCombos } from "../combos/useCombos";
import { readDeviceInfo } from "../device/deviceInfo";
import {
  getBackupSupport,
  readSettingsInfo,
  slotCountOf,
  supportsDualFunction,
} from "../device/featureDetect";
import { readKeyActions } from "../dualFunction/useKeyActions";
import { isConnectionGone, UserError } from "../rpc/errors";
import { call_rpc } from "../rpc/logging";
import { isRecordIntact } from "./crc32";
import { type Backup, type BackupFeature, layerOrderFromBytes } from "./format";
import { BACKUP_NEEDS_FIRMWARE_TEXT, READ_FAILED_TEXT } from "./texts";

const READ_ATTEMPTS = 2;

const isLocked = (e: unknown) =>
  e instanceof MetaError && e.condition === ErrorConditions.UNLOCK_REQUIRED;

const readFailed = () => new UserError(READ_FAILED_TEXT);

// Give the connection for the next request. It throws when nobody wants the backup anymore
type Source = () => RpcConnection;

// Put the parts of a record together. Get undefined when they do not fit, since every part is encoded anew
async function readParts(
  source: Source,
  feature: FeatureId,
  slot: number
): Promise<Uint8Array | undefined> {
  let record: Uint8Array | undefined;
  let offset = 0;

  do {
    const resp = await call_rpc(source(), {
      settings: { backupRead: { feature, slot, offset } },
    });
    const part = resp.settings?.backupRead;
    if (part?.status !== BackupReadStatus.BACKUP_READ_OK) {
      throw readFailed();
    }

    const { totalSize, data } = part;
    record ??= new Uint8Array(totalSize);

    const isMisfit =
      totalSize !== record.length ||
      offset + data.length > totalSize ||
      (data.length === 0 && totalSize > 0);
    if (isMisfit) {
      return undefined;
    }

    record.set(data, offset);
    offset += data.length;
  } while (offset < record.length);

  return record;
}

// Get the record of a slot, which is empty for a slot that needs none
async function readRecord(
  source: Source,
  feature: FeatureId,
  slot: number
): Promise<Uint8Array> {
  for (let attempt = 0; attempt < READ_ATTEMPTS; attempt++) {
    const record = await readParts(source, feature, slot);
    if (record && (record.length === 0 || isRecordIntact(record))) {
      return record;
    }
  }

  throw readFailed();
}

async function readFeature(
  source: Source,
  { id, formatVersion, slotCount }: Info["features"][number]
): Promise<BackupFeature> {
  const records = new Map<number, Uint8Array>();

  for (let slot = 0; slot < slotCount; slot++) {
    const record = await readRecord(source, id, slot);
    if (record.length > 0) {
      records.set(slot, record);
    }
  }

  return { id, formatVersion, slotCount, records };
}

async function readLayerOrder(source: Source): Promise<number[]> {
  const resp = await call_rpc(source(), {
    settings: { backupReadOrder: true },
  });
  const order = resp.settings?.backupReadOrder;
  if (!order) {
    throw readFailed();
  }

  return layerOrderFromBytes(order.layerOrder);
}

async function readBehaviorName(
  source: Source,
  behaviorId: number
): Promise<string> {
  try {
    const resp = await call_rpc(source(), {
      behaviors: { getBehaviorDetails: { behaviorId } },
    });
    const name = resp.behaviors?.getBehaviorDetails?.displayName;
    if (name) {
      return name;
    }
  } catch (e) {
    // Keep a behavior the firmware lacks, since its keys are in the records too
    if (!(e instanceof MetaError) || isLocked(e)) {
      throw e;
    }
  }

  return `unknown behaviour ${behaviorId}`;
}

// Read what tells the user, and a later firmware, what the records hold
async function readDescription(
  source: Source,
  info: Info,
  features: BackupFeature[]
): Promise<Pick<Backup, "behaviors" | "summary">> {
  const resp = await call_rpc(source(), { keymap: { getKeymap: true } });
  const keymap = resp.keymap?.getKeymap;
  if (!keymap) {
    throw readFailed();
  }

  const comboSlots = slotCountOf(info, FeatureId.FEATURE_COMBOS);
  const combos =
    comboSlots > 0
      ? (await readCombos(source(), comboSlots)).flatMap((c) => c ?? [])
      : [];

  const keyActions = supportsDualFunction(info)
    ? await readKeyActions(
        source,
        slotCountOf(info, FeatureId.FEATURE_KEY_ACTIONS)
      )
    : [];
  // Take the slots in the backup, which can hold one that only an unreadable layer uses
  const slotsInBackup =
    features
      .find(({ id }) => id === FeatureId.FEATURE_KEY_ACTIONS)
      ?.records.keys() ?? [];

  const bindings = [
    ...keymap.layers.flatMap((l) => l.bindings),
    ...combos.map((c) => c.binding),
    ...[...slotsInBackup].flatMap((slot) => {
      const actions = keyActions[slot];
      return actions ? [actions.tap, actions.hold] : [];
    }),
  ];
  // Leave out 0, which stands for no behavior
  const ids = new Set(bindings.map((b) => b.behaviorId).filter((id) => id > 0));

  const behaviors = new Map<number, string>();
  for (const id of ids) {
    behaviors.set(id, await readBehaviorName(source, id));
  }

  return {
    behaviors,
    summary: {
      layers: keymap.layers.map((l) => l.name),
      combos: combos.length,
    },
  };
}

const isStorageComplete = ({ storageState, unreadableRecords }: Info) =>
  storageState === StorageState.STORAGE_READY && unreadableRecords === 0;

async function readAll(
  source: Source
): Promise<Omit<Backup, "createdAt" | "reason" | "appVersion">> {
  const info = await readSettingsInfo(source());
  const support = getBackupSupport(info);
  if (!info || !support) {
    throw new UserError(BACKUP_NEEDS_FIRMWARE_TEXT);
  }

  const { name, serial } = await readDeviceInfo(source());

  const features: BackupFeature[] = [];
  for (const feature of info.features) {
    features.push(await readFeature(source, feature));
  }

  const layerOrder = await readLayerOrder(source);
  const description = await readDescription(source, info, features);

  // Ask again, since the storage can fail and another app can change settings meanwhile
  const infoAfter = await readSettingsInfo(source());
  if (!infoAfter) {
    throw readFailed();
  }

  return {
    complete: isStorageComplete(info) && isStorageComplete(infoAfter),
    unsavedChanges: info.unsaved || infoAfter.unsaved,
    keyboard: { name, serial, board: support.board },
    firmware: {
      buildId: info.firmware?.buildId ?? "",
      builtAt: info.firmware?.builtAt ?? 0,
      variant: info.firmware?.variant ?? "",
    },
    layerCount: info.limits?.layerCount ?? 0,
    layerOrder,
    features,
    ...description,
  };
}

// Read every setting of the keyboard, with unsaved changes. Allow no edits meanwhile. It throws a text for the user when that fails
export async function readBackup(
  conn: RpcConnection,
  about: Pick<Backup, "createdAt" | "reason" | "appVersion">,
  // Abort this to send no further request, since one can end a restore that has begun meanwhile
  signal?: AbortSignal
): Promise<Backup> {
  const source: Source = () => {
    if (signal?.aborted) {
      throw new Error("The backup was cancelled");
    }

    return conn;
  };

  try {
    return { ...about, ...(await readAll(source)) };
  } catch (e) {
    if (signal?.aborted || isConnectionGone(e) || isLocked(e)) {
      throw e;
    }

    // Keep the text for a firmware without backups
    if (e instanceof UserError && e.message === BACKUP_NEEDS_FIRMWARE_TEXT) {
      throw e;
    }

    console.error("Failed to read a backup", e);
    throw readFailed();
  }
}
