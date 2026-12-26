import { invoke } from "@tauri-apps/api/core";
import { fileErrorText, type FileError } from "../backup/texts";
import { UserError } from "../rpc/errors";

export interface OpenedFile {
  fileName: string;
  text: string;
}

const isFileError = (e: unknown): e is FileError =>
  typeof e === "object" && e !== null && "code" in e && "text" in e;

// Run a command, and turn its error into a text for the user. The first words of that text tell what failed
async function run<T>(
  failure: string,
  command: string,
  args?: Record<string, unknown>
): Promise<T> {
  try {
    return await invoke<T>(command, args);
  } catch (e) {
    throw isFileError(e) ? new UserError(fileErrorText(e, failure)) : e;
  }
}

const SAVE_FAILURE = "The backup could not be saved";

// Let the user choose the folder for backups. Get its path, or null when the user cancels
export const chooseBackupFolder = () =>
  run<string | null>(
    "The backup folder could not be changed",
    "backup_folder_choose"
  );

// Save to the backup folder without a question, never over another file. Get the path
export const saveBackupInFolder = (baseName: string, content: string) =>
  run<string>(SAVE_FAILURE, "backup_save_auto", { baseName, content });

// Let the user choose the file. Get its path, or null when the user cancels
export const saveBackupAs = (baseName: string, content: string) =>
  run<string | null>(SAVE_FAILURE, "backup_save_as", { baseName, content });

// Let the user choose a backup and read it. Get null when the user cancels
export const openBackup = () =>
  run<OpenedFile | null>("The backup could not be opened", "backup_open");
