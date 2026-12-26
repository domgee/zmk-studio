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
import { makeBackup, saveWithDialog } from "./saveBackup";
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
  // Tell whether the user is about to leave, so no restore may start
  isLeaving: () => boolean;
  // Read the info of the keyboard again. It reports its own errors and gives null then
  readInfoAgain: () => Promise<Info | null>;
  // Forget the undo history and read everything from the keyboard again
  startOver: () => void;
  // Called when it is not known which settings the keyboard has saved
  onSaveUnknown: () => void;
}

// Give what the menu does with backups. The caller refuses edits while a backup or a restore runs, with its file panel
export function useBackup({
  conn,
  idle,
  blockLeaving,
  isLeaving,
  readInfoAgain,
  startOver,
  onSaveUnknown,
}: BackupDeps) {
  const { notify, report, dismiss } = useNotices();
  const [question, setQuestion] = useState<RestoreQuestion | undefined>();
  const answer = useRef<((restore: boolean) => void) | undefined>();
  const unblock = useRef<(() => void) | undefined>();
  // What the restores since the last confirmed one have told the user
  const restoreTexts = useRef<string[]>([]);
  // Goes up when the user leaves
  const visit = useRef(0);

  // Drop the results of what is still running, since the user is leaving
  const dropResults = useCallback(() => {
    visit.current++;
  }, []);

  const watchForLeave = () => {
    const startedIn = visit.current;
    return () => visit.current !== startedIn;
  };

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

  const addRestoreText = (text: string | undefined) => {
    if (text) {
      restoreTexts.current.push(text);
    }
  };

  const clearRestoreTexts = () => {
    restoreTexts.current.forEach(dismiss);
    restoreTexts.current = [];
  };

  // Block in the same step as the answer, so nothing gets in between
  const askToRestore = (backup: Backup, warnings: string[]) =>
    new Promise<boolean>((resolve) => {
      setQuestion({ backup, warnings });

      answer.current = (restore) => {
        if (restore) {
          startBlocking(WAIT_FOR_RESTORE_TEXT);
          clearRestoreTexts();
        }

        resolve(restore);
      };
    });

  const setProgress = (progress: number) =>
    setQuestion((old) => old && { ...old, progress });

  // Hold the user back only while the keyboard is read. A file panel can stay open for long
  const readForBackup = async (rpc: RpcConnection) => {
    startBlocking(WAIT_FOR_BACKUP_TEXT);
    try {
      await idle();
      return await makeBackup(rpc, "manual");
    } finally {
      stopBlocking();
    }
  };

  const backUp = async () => {
    if (!conn) {
      return;
    }

    const hasLeft = watchForLeave();
    try {
      const saved = await saveWithDialog(await readForBackup(conn));
      if (saved && !hasLeft()) {
        notify(savedText(saved));
      }
    } catch (e) {
      if (!hasLeft()) {
        throw e;
      }
    }
  };

  // Get how the restore ended, or undefined when it did not start
  const runRestore = async (rpc: RpcConnection, hasLeft: () => boolean) => {
    await idle();

    const file = await openBackup();
    if (!file || hasLeft()) {
      return undefined;
    }

    const backup = await parseBackup(file.text);
    const { warnings, chunkBytes } = checkTarget(backup, await readTarget(rpc));

    // Do not ask next to the question about unsaved changes, since its answer could end the restore
    if (hasLeft() || isLeaving() || !(await askToRestore(backup, warnings))) {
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

    const hasLeft = watchForLeave();
    try {
      const text = await runRestore(conn, hasLeft);
      if (text) {
        addRestoreText(text);
        notify(text);
      }
    } catch (e) {
      if (!hasLeft()) {
        addRestoreText(errorText(e));
        throw e;
      }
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
    dropResults,
  };
}
