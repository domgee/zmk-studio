// What the update does outside of the app. Each function gives the result that flow.ts goes on with
import {
  ErrorConditions,
  MetaError,
  NoResponseError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import { type Info, UsbState } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { makeBackup } from "../backup/saveBackup";
import { getBackupSupport, readSettingsInfo } from "../device/featureDetect";
import { restartHalf } from "../device/restartHalf";
import { errorText, isConnectionGone } from "../rpc/errors";
import { saveBackupInFolder } from "../tauri/backupFiles";
import {
  onFirmwareWriteProgress,
  scanDrives,
  writeFirmware,
} from "../tauri/firmware";
import type { EffectResult, HalfDrive, Plan } from "./flow";
import { BACKUP_UNSUPPORTED_TEXT, halfName } from "./texts";

const INFO_TIMEOUT_MS = 2000;

// Read the info with a short timeout, so a keyboard that is gone does not hold up the update
export const readInfoFast = (conn: RpcConnection) =>
  readSettingsInfo(conn, { timeoutMs: INFO_TIMEOUT_MS });

// Read which halves are connected. Without an answer there are no halves in the result
export async function readHalves(
  conn: RpcConnection | null
): Promise<EffectResult> {
  try {
    const info = conn && (await readInfoFast(conn));

    if (info) {
      return {
        type: "infoRead",
        halves: info.halves.map(({ id, connected, canRestart, usb }) => ({
          id,
          connected,
          canRestart,
          hasUsbHost: usb === UsbState.USB_HOST,
        })),
      };
    }
  } catch (e) {
    console.warn("No answer about the halves", e);
  }

  return { type: "infoRead" };
}

// Look for drives one scan at a time, since the first one can wait for the user's answer to macOS
export function createScanner() {
  let last: Promise<unknown> = Promise.resolve();

  return async ({ board }: Plan): Promise<EffectResult> => {
    const result = last.then(scanDrives);
    last = result.catch(() => {});

    const drives: Record<number, HalfDrive> = {};
    try {
      for (const drive of await result) {
        if (drive.board === board.board) {
          drives[drive.half] = drive;
        }
      }
    } catch (e) {
      console.error("Failed to look for drives", e);
      board.halves.forEach(({ id }) => {
        drives[id] = { status: "unreadable", driveId: null };
      });
    }

    return { type: "scanned", drives };
  };
}

export async function restartForUpdate(
  conn: RpcConnection | null,
  { board }: Plan,
  id: number
): Promise<EffectResult> {
  const answered = (
    answer: "sent" | "none" | "locked" | "refused"
  ): EffectResult => ({ type: "restartAnswered", answer });

  if (!conn) {
    return answered("none");
  }

  try {
    await restartHalf(conn, { id, name: halfName(board, id) });
    return answered("sent");
  } catch (e) {
    if (isConnectionGone(e) || e instanceof NoResponseError) {
      return answered("none");
    }

    const isLocked =
      e instanceof MetaError && e.condition === ErrorConditions.UNLOCK_REQUIRED;
    return answered(isLocked ? "locked" : "refused");
  }
}

export async function writeHalf(
  { board, target, useChosen }: Plan,
  half: number,
  driveId: string,
  onProgress: (written: number, total: number) => void
): Promise<EffectResult> {
  // Copy without the progress when it cannot be followed
  const unlisten = await onFirmwareWriteProgress((progress) => {
    if (progress.half === half) {
      onProgress(progress.written, progress.total);
    }
  }).catch(() => undefined);

  try {
    const result = await writeFirmware({
      board: board.board,
      half,
      driveId,
      useChosen,
      buildId: target.buildId,
    });

    return { type: "written", result };
  } catch (e) {
    const text = e instanceof Error ? e.message : `${e}`;

    return { type: "written", result: { status: "rejected", text } };
  } finally {
    unlisten?.();
  }
}

// Save a backup in the backup folder. When onRead tells that nobody waits for it anymore, it is not saved
export async function backUpForUpdate(
  conn: RpcConnection,
  info: Info | null | undefined,
  onRead: () => boolean
): Promise<EffectResult | undefined> {
  if (info && !getBackupSupport(info)) {
    return { type: "backupFailed", reason: BACKUP_UNSUPPORTED_TEXT };
  }

  try {
    const file = await makeBackup(conn, "before-update");
    if (!onRead()) {
      return undefined;
    }

    const path = await saveBackupInFolder(file.name, file.content);
    return { type: "backupSaved", path, complete: file.complete };
  } catch (e) {
    return {
      type: "backupFailed",
      reason: errorText(e) ?? "The connection to the keyboard is closed.",
    };
  }
}
