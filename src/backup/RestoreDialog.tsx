import { ConfirmDialog } from "../misc/ConfirmDialog";
import { NoticeList } from "../misc/Notices";
import type { Backup } from "./format";
import { restoreQuestionText } from "./texts";

export interface RestoreQuestion {
  backup: Backup;
  // What applies to this backup and this keyboard
  warnings: string[];
  // Set while the restore runs, from 0 to 1
  progress?: number;
}

export interface RestoreDialogProps {
  question: RestoreQuestion | undefined;
  onAnswer: (restore: boolean) => void;
}

export const RestoreDialog = ({ question, onAnswer }: RestoreDialogProps) => {
  const progress = question?.progress;

  return (
    <ConfirmDialog
      open={!!question}
      title="Restore this backup?"
      busy={progress !== undefined}
      buttons={[{ label: "Restore", onClick: () => onAnswer(true) }]}
      onCancel={() => onAnswer(false)}
    >
      {question && <p>{restoreQuestionText(question.backup)}</p>}
      {question?.warnings.map((text) => <p key={text}>{text}</p>)}
      {progress !== undefined && (
        <>
          <p role="status">Restoring… {Math.floor(progress * 100)} %</p>
          <NoticeList />
        </>
      )}
    </ConfirmDialog>
  );
};
