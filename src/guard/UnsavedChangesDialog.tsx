import { ConfirmDialog } from "../misc/ConfirmDialog";
import type { GuardChoice, GuardState } from "./unsavedGuard";

export interface UnsavedChangesDialogProps {
  state: GuardState;
  locked: boolean;
  // The name of the half that holds the settings, when the keyboard reports it
  settingsHalfName?: string;
  onChoice: (choice: GuardChoice) => void;
}

export const UnsavedChangesDialog = ({
  state,
  locked,
  settingsHalfName,
  onChoice,
}: UnsavedChangesDialogProps) => {
  const open = state.phase === "asking" || state.phase === "working";
  const isRestart = open && state.action.kind === "restart";
  const error = state.phase === "asking" ? state.error : undefined;

  return (
    <ConfirmDialog
      open={open}
      title="Unsaved changes"
      busy={state.phase === "working"}
      buttons={
        locked
          ? [
              {
                label: "Leave them on the keyboard",
                onClick: () => onChoice("leave"),
              },
            ]
          : [
              { label: "Save", onClick: () => onChoice("save") },
              { label: "Discard", onClick: () => onChoice("discard") },
            ]
      }
      onCancel={() => onChoice("cancel")}
    >
      {locked ? (
        <>
          <p>
            The keyboard is using changes that are not saved, and it is locked.
            Press its Studio unlock key to save or discard them.
          </p>
          {isRestart && settingsHalfName && (
            <p>A restart of the {settingsHalfName} half loses them.</p>
          )}
        </>
      ) : (
        <p>
          The keyboard is using changes that are not saved. They are lost when
          it loses power or restarts.
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </ConfirmDialog>
  );
};
