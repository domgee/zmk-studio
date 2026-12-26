import { PropsWithChildren } from "react";
import { GenericModal } from "../GenericModal";
import { useModalRef } from "./useModalRef";

export interface DialogButton {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  buttons: DialogButton[];
  // Block the buttons while a choice is being carried out
  busy?: boolean;
  // Use another word than Cancel when there is nothing left to cancel
  cancelLabel?: string;
  onCancel: () => void;
}

// Show a question with its choices and a Cancel button, which the Escape key uses too
export const ConfirmDialog = ({
  open,
  title,
  buttons,
  busy,
  cancelLabel = "Cancel",
  onCancel,
  children,
}: PropsWithChildren<ConfirmDialogProps>) => {
  const ref = useModalRef(open);

  return (
    <GenericModal
      ref={ref}
      className="max-w-[50vw]"
      onCancel={(e) => {
        // Let the open state alone decide when the dialog closes
        e.preventDefault();
        onCancel();
      }}
    >
      {open && (
        <>
          <h2 className="my-2 text-lg">{title}</h2>
          <div className="flex flex-col gap-2">{children}</div>
          <div className="flex justify-end mt-4 gap-3">
            {[
              ...buttons,
              { label: cancelLabel, onClick: onCancel, disabled: false },
            ].map((b) => (
              <button
                key={b.label}
                type="button"
                disabled={busy || b.disabled}
                className="rounded bg-base-200 hover:bg-base-300 disabled:opacity-50 px-3 py-2"
                onClick={b.onClick}
              >
                {b.label}
              </button>
            ))}
          </div>
        </>
      )}
    </GenericModal>
  );
};
