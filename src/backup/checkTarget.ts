import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import type { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { readDeviceInfo } from "../device/deviceInfo";
import { getBackupSupport, readSettingsInfo } from "../device/featureDetect";
import { UserError } from "../rpc/errors";
import { call_rpc } from "../rpc/logging";
import type { Backup } from "./format";
import {
  featureName,
  hasLedSettings,
  needsNewerFirmwareText,
  NO_LED_SETTINGS_TEXT,
  RESTORE_NEEDS_FIRMWARE_TEXT,
  restoreBlockedText,
  wrongBoardText,
} from "./texts";

// The keyboard a backup is restored to
export interface RestoreTarget {
  // Null when the firmware has no settings service
  info: Info | null;
  serial: string;
  behaviorIds: number[];
}

export async function readTarget(conn: RpcConnection): Promise<RestoreTarget> {
  const info = await readSettingsInfo(conn);
  const { serial } = await readDeviceInfo(conn);
  const resp = await call_rpc(conn, { behaviors: { listAllBehaviors: true } });

  return {
    info,
    serial,
    behaviorIds: resp.behaviors?.listAllBehaviors?.behaviors ?? [],
  };
}

// Get what the firmware lacks for a backup, or undefined when it has everything
function findMissing(
  { features, layerCount, layerOrder }: Backup,
  info: Info
): string | undefined {
  const maxLayers = info.limits?.layerCount ?? 0;
  const neededLayers = Math.max(layerCount, ...layerOrder.map((id) => id + 1));
  if (neededLayers > maxLayers) {
    return `${neededLayers} layers`;
  }

  for (const { id, formatVersion, records } of features) {
    const supported = info.features.find((f) => f.id === id);
    if (!supported) {
      return featureName(id);
    }

    if (formatVersion > supported.formatVersion) {
      return `a newer format of ${featureName(id)}`;
    }

    if ([...records.keys()].some((slot) => slot >= supported.slotCount)) {
      return `more room for ${featureName(id)}`;
    }
  }

  return undefined;
}

export interface RestoreTerms {
  // What the user must know before the restore
  warnings: string[];
  // The most bytes of a record in one request
  chunkBytes: number;
}

// Refuse a backup that does not fit the keyboard, with a text for the user
export function checkTarget(
  backup: Backup,
  { info, serial, behaviorIds }: RestoreTarget
): RestoreTerms {
  const support = getBackupSupport(info);
  if (!info || !support) {
    throw new UserError(RESTORE_NEEDS_FIRMWARE_TEXT);
  }

  const { keyboard } = backup;
  if (keyboard.board !== support.board) {
    throw new UserError(wrongBoardText(keyboard.board));
  }

  const blocked = restoreBlockedText(info);
  if (blocked) {
    throw new UserError(blocked);
  }

  const missing = findMissing(backup, info);
  if (missing) {
    throw new UserError(needsNewerFirmwareText(missing));
  }

  const warnings: string[] = [];

  if (info.unsaved) {
    warnings.push(
      "Your unsaved changes are lost, also when the keyboard cannot save the backup."
    );
  }

  if (keyboard.serial !== serial) {
    warnings.push(
      `The backup comes from another keyboard of this model (${keyboard.name}, serial ending ${keyboard.serial.slice(-4)}).`
    );
  }

  if (!backup.complete) {
    warnings.push("The backup is incomplete.");
  }

  if (hasLedSettings(info.features) && !hasLedSettings(backup.features)) {
    warnings.push(NO_LED_SETTINGS_TEXT);
  }

  const unknownBehaviors = [...backup.behaviors]
    .filter(([id]) => !behaviorIds.includes(id))
    .map(([, name]) => name);
  if (unknownBehaviors.length > 0) {
    warnings.push(
      `These behaviours are not in this firmware, and their keys will do nothing: ${unknownBehaviors.join(", ")}.`
    );
  }

  return { warnings, chunkBytes: support.chunkBytes };
}
