import { UsbState, type Half } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { ConfirmDialog } from "../misc/ConfirmDialog";
import { SETTINGS_HALF_ID } from "./restartHalf";

export interface RestartDialogProps {
  half: Half | undefined;
  onConfirm: (half: Half) => void;
  onCancel: () => void;
}

export const RestartDialog = ({
  half,
  onConfirm,
  onCancel,
}: RestartDialogProps) => (
  <ConfirmDialog
    open={!!half}
    title={`Restart the ${half?.name} half to its bootloader?`}
    buttons={[
      {
        label: "It is on USB, restart",
        onClick: () => half && onConfirm(half),
      },
    ]}
    onCancel={onCancel}
  >
    <p>
      Connect the {half?.name} half to this Mac with a USB cable first. Without
      USB the bootloader returns to the firmware after a few seconds. The half
      then shows up as a USB drive for a firmware file.
    </p>
    {half?.id === SETTINGS_HALF_ID && half.usb !== UsbState.USB_HOST && (
      <p>
        The keyboard reports that this half is not connected to a computer over
        USB.
      </p>
    )}
  </ConfirmDialog>
);
