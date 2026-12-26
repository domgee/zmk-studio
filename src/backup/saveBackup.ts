import { getVersion } from "@tauri-apps/api/app";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import { saveBackupAs } from "../tauri/backupFiles";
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
  reason: BackupReason,
  signal?: AbortSignal
): Promise<BackupFile> {
  const about = {
    createdAt: new Date(),
    reason,
    appVersion: await getVersion(),
  };
  const backup = await readBackup(conn, about, signal);

  return {
    name: backupName(backup),
    content: await buildBackup(backup),
    complete: backup.complete,
    unsavedChanges: backup.unsavedChanges,
  };
}

// Let the user choose where to save a backup. Get null when the user cancels
export async function saveWithDialog({
  name,
  content,
  complete,
  unsavedChanges,
}: BackupFile): Promise<SavedBackup | null> {
  const path = await saveBackupAs(name, content);

  return path === null ? null : { path, complete, unsavedChanges };
}
