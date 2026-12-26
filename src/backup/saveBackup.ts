import { getVersion } from "@tauri-apps/api/app";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import { saveBackupAs, saveBackupInFolder } from "../tauri/backupFiles";
import { type BackupReason, backupName, buildBackup } from "./format";
import { readBackup } from "./readBackup";

export interface SavedBackup {
  path: string;
  // False when the keyboard could not read all of its saved settings
  complete: boolean;
  unsavedChanges: boolean;
}

// A backup that is read from the keyboard and not saved yet
export interface BackupFile extends Omit<SavedBackup, "path"> {
  // Without the extension
  name: string;
  content: string;
}

// Read a backup from the keyboard. Nothing after this needs the keyboard
export async function makeBackup(
  conn: RpcConnection,
  reason: BackupReason
): Promise<BackupFile> {
  const backup = await readBackup(conn, {
    createdAt: new Date(),
    reason,
    appVersion: await getVersion(),
  });

  return {
    name: backupName(backup),
    content: await buildBackup(backup),
    complete: backup.complete,
    unsavedChanges: backup.unsavedChanges,
  };
}

const toSaved = (
  path: string,
  { complete, unsavedChanges }: BackupFile
): SavedBackup => ({ path, complete, unsavedChanges });

// Let the user choose where to save a backup. Get null when the user cancels
export async function saveWithDialog(
  file: BackupFile
): Promise<SavedBackup | null> {
  const path = await saveBackupAs(file.name, file.content);

  return path === null ? null : toSaved(path, file);
}

// Save a backup in the backup folder without a dialog, before the firmware is updated.
// It throws when there is no backup, with a reason that errorText gives. An incomplete one is saved and marked in the result
export async function backUpBeforeUpdate(
  conn: RpcConnection
): Promise<SavedBackup> {
  const file = await makeBackup(conn, "before-update");

  return toSaved(await saveBackupInFolder(file.name, file.content), file);
}
