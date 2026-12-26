import { ConfirmDialog, type DialogButton } from "../misc/ConfirmDialog";
import type { GuardChoice, GuardState } from "./unsavedGuard";

export interface UnsavedChangesDialogProps {
  state: GuardState;
  locked: boolean;
  storageBroken: boolean;
  onChoice: (choice: GuardChoice) => void;
}

export const UnsavedChangesDialog = ({
  state,
  locked,
  storageBroken,
  onChoice,
}: UnsavedChangesDialogProps) => {
  const open = state.phase === "asking" || state.phase === "working";
  const checkFailed = state.phase === "asking" && state.checkFailed;
  const error = state.phase === "asking" ? state.error : undefined;
  const isUpdate = open && state.action.kind === "update";
  // The keyboard refuses a restart while it is locked, and an update needs its backup, so there is nothing to go on to
  const needsUnlock =
    locked && open && (state.action.kind === "restart" || isUpdate);

  const button = (label: string, choice: GuardChoice): DialogButton => ({
    label,
    onClick: () => onChoice(choice),
  });

  let buttons: DialogButton[];
  if (needsUnlock || (checkFailed && isUpdate)) {
    buttons = [];
  } else if (checkFailed) {
    buttons = [button("Continue anyway", "leave")];
  } else if (locked) {
    buttons = [button("Leave them on the keyboard", "leave")];
  } else {
    buttons = [button("Save", "save"), button("Discard", "discard")];
  }

  let text: string;
  if (checkFailed) {
    text = "The app could not check for unsaved changes.";
  } else if (locked) {
    text =
      "The keyboard is using changes that are not saved, and it is locked. Press its Studio unlock key to save or discard them.";
  } else {
    text =
      "The keyboard is using changes that are not saved. They are lost when it loses power or restarts.";
  }

  return (
    <ConfirmDialog
      open={open}
      title="Unsaved changes"
      busy={state.phase === "working"}
      buttons={buttons}
      onCancel={() => onChoice("cancel")}
    >
      <p>{text}</p>
      {storageBroken && !checkFailed && !locked && (
        <p>
          The settings storage cannot be used, so Discard loads the built-in
          keymap.
        </p>
      )}
      {needsUnlock && (
        <p>
          {isUpdate
            ? "Press the Studio unlock key first."
            : "The restart needs the unlock too. Press the Studio unlock key."}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
    </ConfirmDialog>
  );
};
