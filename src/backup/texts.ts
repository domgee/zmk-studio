import {
  FeatureId,
  type Info,
  RestoreStatus,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { LED_FEATURES } from "../device/featureDetect";
import { errorText, storageAdvice, storageProblem } from "../rpc/errors";
import type { SavedBackup } from "./saveBackup";
import type { Backup } from "./format";
import type { RestoreResult } from "./restore";

export const BACKUP_NEEDS_FIRMWARE_TEXT =
  "This firmware cannot make a backup. Update the firmware first.";

export const READ_FAILED_TEXT =
  "The keyboard's settings could not be read. No backup was made.";

export const NOT_A_BACKUP_TEXT = "This file is not a ZMK Studio backup.";

export const NEWER_APP_TEXT =
  "This backup was made by a newer app. Update the app to restore it.";

export const DAMAGED_TEXT =
  "This backup file is damaged or was changed. It cannot be restored.";

export const RESTORE_NEEDS_FIRMWARE_TEXT =
  "This firmware cannot restore a backup. Update the firmware first.";

export const WAIT_FOR_BACKUP_TEXT = "Wait until the backup is done.";

export const WAIT_FOR_RESTORE_TEXT = "Wait until the restore is done.";

const UNREADABLE_RECORDS_TEXT =
  "Some saved settings on the keyboard could not be read, so a restore is not possible. Install the firmware that saved them again, or clear the storage with Restore Stock Settings, which deletes them.";

const REFUSED_TEXT =
  "The keyboard refused the backup. Nothing was changed. Try again.";

const UNKNOWN_RESULT_TEXT =
  "It is not known whether the backup was restored. Check the keyboard, and restore again if needed.";

const FEATURE_NAMES: Partial<Record<number, string>> = {
  [FeatureId.FEATURE_KEYMAP]: "the keymap",
  [FeatureId.FEATURE_COMBOS]: "the combos",
  [FeatureId.FEATURE_KEY_ACTIONS]: "the dual-function keys",
  [FeatureId.FEATURE_HOLD_TAP_GLOBAL]: "the dual-function options",
  [FeatureId.FEATURE_HOLD_TAP_POSITIONS]: "the timing of key positions",
  [FeatureId.FEATURE_LED_COLORS]: "the LED colours",
  [FeatureId.FEATURE_LED_PALETTE]: "the LED palette",
  [FeatureId.FEATURE_LED_OPTIONS]: "the LED options",
};

// The user never sees the slot numbers of these
const SLOTLESS_FEATURES: number[] = [
  FeatureId.FEATURE_KEY_ACTIONS,
  FeatureId.FEATURE_HOLD_TAP_GLOBAL,
  FeatureId.FEATURE_HOLD_TAP_POSITIONS,
  ...LED_FEATURES,
];

// A backup of a newer app can hold features that this app does not know
export const featureName = (id: number) => FEATURE_NAMES[id] ?? `feature ${id}`;

const asSentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);

const count = (n: number, name: string) => `${n} ${name}${n === 1 ? "" : "s"}`;

const pad = (n: number) => n.toString().padStart(2, "0");

// Get the parts of a time in the time zone of the user
export const localTime = (date: Date) => ({
  day: [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join(
    "-"
  ),
  time: [date.getHours(), date.getMinutes(), date.getSeconds()].map(pad),
});

export function savedText({ path, complete, unsavedChanges }: SavedBackup) {
  const sentences = [`Backup saved to ${path}.`];

  if (unsavedChanges) {
    sentences.push("It includes your unsaved changes.");
  }

  if (!complete) {
    sentences.push(
      "It is incomplete, because the keyboard could not read some of its saved settings."
    );
  }

  return sentences.join(" ");
}

export const wrongBoardText = (board: string) =>
  `This backup is for another keyboard model (${board || "unknown"}).`;

export const needsNewerFirmwareText = (what: string) =>
  `This backup needs newer firmware (${what}). Update the firmware first.`;

export const NO_LED_SETTINGS_TEXT =
  "This backup has no LED settings. The LED colours, the palette, the turn-off time and the battery key settings return to their defaults.";

// Tell whether a backup or a firmware has a part of the LED settings
export const hasLedSettings = (features: { id: number }[]) =>
  features.some(({ id }) => (LED_FEATURES as number[]).includes(id));

// Get why the storage of the keyboard does not allow a restore, or undefined when it does
export function restoreBlockedText(info: Info): string | undefined {
  if (info.storageState !== StorageState.STORAGE_READY) {
    return `${storageProblem(info.storageState)}, so a restore is not possible. ${storageAdvice(info.storageState)}`;
  }

  return info.unreadableRecords > 0 ? UNREADABLE_RECORDS_TEXT : undefined;
}

export function restoreQuestionText({
  createdAt,
  features,
  keyboard,
  layerOrder,
  summary,
}: Backup): string {
  const { day, time } = localTime(createdAt);
  const content = `${count(layerOrder.length, "layer")}, ${count(summary.combos, "combo")}`;
  const settings = hasLedSettings(features)
    ? "combos, dual-function options and LED settings"
    : "combos and dual-function options";

  return `Backup of ${keyboard.name} from ${day} ${time.slice(0, 2).join(":")}: ${content}. It replaces all layers, layer names, ${settings} on the keyboard and is saved at once. This cannot be undone.`;
}

const STATUS_TEXTS: Partial<Record<RestoreStatus, string>> = {
  [RestoreStatus.RESTORE_OK]: "The backup is restored and saved.",
  [RestoreStatus.RESTORE_ERR_NO_UNLOCK_KEY]:
    "The backup has no Studio unlock key that a key press can reach, so the keyboard could not be unlocked afterwards. Nothing was changed.",
  [RestoreStatus.RESTORE_ERR_BUSY]:
    "The keyboard was busy with pressed keys. Nothing was changed. Release all keys and try again.",
  [RestoreStatus.RESTORE_ERR_NO_SPACE]:
    "There is not enough room on the keyboard for the backup. It uses its saved settings again.",
  [RestoreStatus.RESTORE_ERR_SAVE_FAILED]:
    "The keyboard could not save the backup. It uses its saved settings again.",
  [RestoreStatus.RESTORE_ERR_NOT_SAVED]:
    "The backup is in use on the keyboard but is not saved. Choose Save to try again, or Discard to go back to the saved settings.",
  [RestoreStatus.RESTORE_ERR_SAVE_UNKNOWN]:
    "The backup is in use on the keyboard, but it is not known whether it was saved. Do not choose Discard. Switch the keyboard off and on, connect again and check the settings.",
};

// Tell how a restore ended. The info is the one the keyboard gave after it, when it gave one
export function restoreResultText(
  result: RestoreResult,
  info: Info | null
): string {
  if (result.kind === "unknown") {
    return UNKNOWN_RESULT_TEXT;
  }

  if (result.kind === "stopped") {
    const reason =
      errorText(result.error) ?? "The connection to the keyboard is closed.";
    return `The restore stopped: ${asSentence(reason)} Nothing was changed.`;
  }

  const { status, feature, slot } = result;

  if (status === RestoreStatus.RESTORE_ERR_INVALID_RECORD) {
    const place = SLOTLESS_FEATURES.includes(feature)
      ? featureName(feature)
      : `${featureName(feature)}, slot ${slot}`;
    return `The keyboard refused the backup (${place}). Nothing was changed.`;
  }

  if (status === RestoreStatus.RESTORE_ERR_STORAGE && info) {
    return restoreBlockedText(info) ?? REFUSED_TEXT;
  }

  const text = STATUS_TEXTS[status] ?? REFUSED_TEXT;

  // The keyboard uses the built-in version of a saved record that it cannot read
  const isBackToSaved =
    status === RestoreStatus.RESTORE_ERR_NO_SPACE ||
    status === RestoreStatus.RESTORE_ERR_SAVE_FAILED;
  if (isBackToSaved && info && info.unreadableRecords > 0) {
    return `${text} Some of them could not be read and show their built-in version.`;
  }

  return text;
}

export interface FileError {
  code: "bootloader_drive" | "permission_denied" | "settings_unreadable" | "io";
  // What the system says
  text: string;
}

// Get the text for a file the desktop side could not use. The first words tell what failed
export function fileErrorText({ code, text }: FileError, failure: string) {
  switch (code) {
    case "permission_denied":
      return "macOS blocked access to the backup folder. Allow ZMK Studio under System Settings, Privacy & Security, Files and Folders, or choose another backup folder.";
    case "bootloader_drive":
      return "A backup cannot go on a bootloader drive. Choose another folder.";
    case "settings_unreadable":
      return "The app's settings file could not be read, so the backup folder is not known. Choose the backup folder again.";
    default:
      return asSentence(`${failure}: ${text}`);
  }
}
