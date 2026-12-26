import { getVersion } from "@tauri-apps/api/app";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import { saveBackupAs, saveBackupInFolder } from "../tauri/backupFiles";
import {
  type Backup,
  type BackupReason,
  backupName,
  buildBackup,
} from "./format";
import { readBackup } from "./readBackup";

export interface SavedBackup {
  path: string;
  // False when the keyboard could not read all of its saved settings
  complete: boolean;
  unsavedChanges: boolean;
}

async function makeBackup(conn: RpcConnection, reason: BackupReason) {
  const backup = await readBackup(conn, {
    createdAt: new Date(),
    reason,
    appVersion: await getVersion(),
  });

  return {
    backup,
    name: backupName(backup),
    content: await buildBackup(backup),
  };
}

const toSaved = (
  path: string,
  { complete, unsavedChanges }: Backup
): SavedBackup => ({ path, complete, unsavedChanges });

// Let the user choose the file of a backup. Get null when the user cancels
export async function backUpWithDialog(
  conn: RpcConnection
): Promise<SavedBackup | null> {
  const { backup, name, content } = await makeBackup(conn, "manual");
  const path = await saveBackupAs(name, content);

  return path === null ? null : toSaved(path, backup);
}

// Save a backup in the backup folder without a dialog, before the firmware is updated.
// It throws when there is no backup, with a reason that errorText gives. An incomplete one is saved and marked in the result
export async function backUpBeforeUpdate(
  conn: RpcConnection
): Promise<SavedBackup> {
  const { backup, name, content } = await makeBackup(conn, "before-update");

  return toSaved(await saveBackupInFolder(name, content), backup);
}
