import { useCallback, useEffect, useRef, useState } from "react";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import type { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { useNotices } from "../misc/Notices";
import { errorText } from "../rpc/errors";
import { chooseBackupFolder, openBackup } from "../tauri/backupFiles";
import { checkTarget, readTarget } from "./checkTarget";
import { type Backup, parseBackup } from "./format";
import { isSaveUnknown, mayHaveChanged, restoreBackup } from "./restore";
import type { RestoreQuestion } from "./RestoreDialog";
import { backUpWithDialog } from "./saveBackup";
import {
  restoreResultText,
  savedText,
  WAIT_FOR_BACKUP_TEXT,
  WAIT_FOR_RESTORE_TEXT,
} from "./texts";

export interface BackupDeps {
  conn: RpcConnection | null;
  // Wait until every edit made so far has been answered
  idle: () => Promise<void>;
  // Refuse to leave the connection and the app until the returned function is called
  blockLeaving: (text: string) => () => void;
  // Read the info of the keyboard again. It reports its own errors and gives null then
  readInfoAgain: () => Promise<Info | null>;
  // Forget the undo history and read everything from the keyboard again
  startOver: () => void;
  // Called when it is not known which settings the keyboard has saved
  onSaveUnknown: () => void;
}

// Give what the menu does with backups. The caller refuses edits while a backup or a restore runs
export function useBackup({
  conn,
  idle,
  blockLeaving,
  readInfoAgain,
  startOver,
  onSaveUnknown,
}: BackupDeps) {
  const { notify, report, dismiss } = useNotices();
  const [question, setQuestion] = useState<RestoreQuestion | undefined>();
  const answer = useRef<((restore: boolean) => void) | undefined>();
  const unblock = useRef<(() => void) | undefined>();
  const restoreResult = useRef<string | undefined>();

  const stopBlocking = useCallback(() => {
    unblock.current?.();
    unblock.current = undefined;
  }, []);

  const startBlocking = useCallback(
    (text: string) => {
      stopBlocking();
      unblock.current = blockLeaving(text);
    },
    [blockLeaving, stopBlocking]
  );

  // Answer the open question, if there is one
  const answerRestore = useCallback((restore: boolean) => {
    answer.current?.(restore);
    answer.current = undefined;
  }, []);

  // Without the keyboard there is nothing left to ask or to cut off
  useEffect(() => {
    if (!conn) {
      answerRestore(false);
      stopBlocking();
    }
  }, [conn, answerRestore, stopBlocking]);

  // Let the user leave while the question is open. Block again in the same step as the answer, so nothing gets in between
  const askToRestore = (backup: Backup, warnings: string[]) =>
    new Promise<boolean>((resolve) => {
      stopBlocking();
      setQuestion({ backup, warnings });

      answer.current = (restore) => {
        if (restore) {
          startBlocking(WAIT_FOR_RESTORE_TEXT);
        }

        resolve(restore);
      };
    });

  const setProgress = (progress: number) =>
    setQuestion((old) => old && { ...old, progress });

  const backUp = async () => {
    if (!conn) {
      return;
    }

    startBlocking(WAIT_FOR_BACKUP_TEXT);
    try {
      await idle();

      const saved = await backUpWithDialog(conn);
      if (saved) {
        notify(savedText(saved));
      }
    } finally {
      stopBlocking();
    }
  };

  // Get how the restore ended, or undefined when the user cancelled it
  const runRestore = async (rpc: RpcConnection) => {
    await idle();

    const file = await openBackup();
    if (!file) {
      return undefined;
    }

    const backup = await parseBackup(file.text);
    const { warnings, chunkBytes } = checkTarget(backup, await readTarget(rpc));

    if (!(await askToRestore(backup, warnings))) {
      return undefined;
    }

    setProgress(0);
    const result = await restoreBackup(rpc, backup, chunkBytes, setProgress);

    if (isSaveUnknown(result)) {
      onSaveUnknown();
    }

    const info = await readInfoAgain();
    if (mayHaveChanged(result)) {
      startOver();
    }

    return restoreResultText(result, info);
  };

  const restoreFromFile = async () => {
    if (!conn) {
      return;
    }

    // Take the last result away, so it is not read as the one of this restore
    if (restoreResult.current) {
      dismiss(restoreResult.current);
      restoreResult.current = undefined;
    }

    startBlocking(WAIT_FOR_RESTORE_TEXT);
    try {
      const text = await runRestore(conn);
      if (text) {
        restoreResult.current = text;
        notify(text);
      }
    } catch (e) {
      restoreResult.current = errorText(e);
      throw e;
    } finally {
      stopBlocking();
      setQuestion(undefined);
    }
  };

  const changeBackupFolder = async () => {
    try {
      const folder = await chooseBackupFolder();
      if (folder !== null) {
        notify(`Backups are kept in ${folder}.`);
      }
    } catch (e) {
      report(e);
    }
  };

  return {
    question,
    answerRestore,
    backUp,
    restoreFromFile,
    changeBackupFolder,
  };
}
