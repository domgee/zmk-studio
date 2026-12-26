import { useCallback, useEffect, useRef, useState } from "react";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import type { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { useNotices } from "../misc/Notices";
import { chooseBackupFolder, openBackup } from "../tauri/backupFiles";
import { checkTarget, readTarget } from "./checkTarget";
import { type Backup, parseBackup } from "./format";
import { mayHaveChanged, restoreBackup } from "./restore";
import type { RestoreQuestion } from "./RestoreDialog";
import { backUpWithDialog } from "./saveBackup";
import { restoreResultText, savedText } from "./texts";

export interface BackupDeps {
  conn: RpcConnection | null;
  // Read the info of the keyboard again. It reports its own errors and gives null then
  readInfoAgain: () => Promise<Info | null>;
  // Forget the undo history and read everything from the keyboard again
  startOver: () => void;
}

// Give what the menu does with backups. The caller refuses edits while one of the two requests to the keyboard runs
export function useBackup({ conn, readInfoAgain, startOver }: BackupDeps) {
  const { notify, report } = useNotices();
  const [question, setQuestion] = useState<RestoreQuestion | undefined>();
  const answer = useRef<((restore: boolean) => void) | undefined>();

  const answerRestore = useCallback(
    (restore: boolean) => answer.current?.(restore),
    []
  );

  // Close the question when the keyboard is gone
  useEffect(() => {
    if (!conn) {
      answerRestore(false);
    }
  }, [conn, answerRestore]);

  const askToRestore = (backup: Backup, warnings: string[]) =>
    new Promise<boolean>((resolve) => {
      answer.current = resolve;
      setQuestion({ backup, warnings });
    });

  const setProgress = (progress: number) =>
    setQuestion((old) => old && { ...old, progress });

  const backUp = async () => {
    if (!conn) {
      return;
    }

    const saved = await backUpWithDialog(conn);
    if (saved) {
      notify(savedText(saved));
    }
  };

  const restoreFromFile = async () => {
    if (!conn) {
      return;
    }

    const file = await openBackup();
    if (!file) {
      return;
    }

    const backup = await parseBackup(file.text);
    const { warnings, chunkBytes } = checkTarget(
      backup,
      await readTarget(conn)
    );

    try {
      if (!(await askToRestore(backup, warnings))) {
        return;
      }

      setProgress(0);
      const result = await restoreBackup(conn, backup, chunkBytes, setProgress);

      const info = await readInfoAgain();
      if (mayHaveChanged(result)) {
        startOver();
      }

      notify(restoreResultText(result, info));
    } finally {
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
