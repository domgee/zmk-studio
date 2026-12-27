import {
  Button,
  Collection,
  Menu,
  MenuItem,
  MenuTrigger,
  Popover,
} from "react-aria-components";
import { useContext, useEffect, useState } from "react";
import { useModalRef } from "./misc/useModalRef";
import { LockStateContext } from "./rpc/LockStateContext";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import { ConnectionContext } from "./rpc/ConnectionContext";
import { ChevronDown, Undo2, Redo2, Save, Trash2 } from "lucide-react";
import { Tooltip } from "./misc/Tooltip";
import { GenericModal } from "./GenericModal";
import type { Half } from "@zmkfirmware/zmk-studio-ts-client/settings";

// Marks a button for the history, which must act on what was there before an unfinished edit
const DROPS_DRAFT = { "data-drops-draft": true };

export interface AppHeaderProps {
  connectedDeviceLabel?: string;
  unsaved?: boolean;
  // Block Save, Discard, backups, updates and Restore while one of them, or a check before leaving, is running
  busy?: boolean;
  onSave?: () => void | Promise<void>;
  onDiscard?: () => void | Promise<void>;
  onUndo?: () => Promise<void>;
  onRedo?: () => Promise<void>;
  onResetSettings?: () => void | Promise<void>;
  onDisconnect?: () => void | Promise<void>;
  // Whether the firmware can make and restore a backup
  canBackUp?: boolean;
  onBackUp?: () => void | Promise<void>;
  onRestoreBackup?: () => void | Promise<void>;
  onChangeBackupFolder?: () => void | Promise<void>;
  onUpdateFirmware?: () => void;
  // The parts of the keyboard that can restart to their bootloader
  halves?: Half[];
  onRestart?: (half: Half) => void;
  // Called when the device menu opens, to refresh what it shows
  onMenuOpened?: () => void;
  canUndo?: boolean;
  canRedo?: boolean;
}

export const AppHeader = ({
  connectedDeviceLabel,
  unsaved,
  busy,
  canRedo,
  canUndo,
  onRedo,
  onUndo,
  onSave,
  onDiscard,
  onDisconnect,
  onResetSettings,
  canBackUp,
  onBackUp,
  onRestoreBackup,
  onChangeBackupFolder,
  onUpdateFirmware,
  halves = [],
  onRestart,
  onMenuOpened,
}: AppHeaderProps) => {
  const [showSettingsReset, setShowSettingsReset] = useState(false);

  const lockState = useContext(LockStateContext);
  const connectionState = useContext(ConnectionContext);

  useEffect(() => {
    if (
      (!connectionState.conn ||
        lockState != LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED) &&
      showSettingsReset
    ) {
      setShowSettingsReset(false);
    }
  }, [lockState, showSettingsReset]);

  const showSettingsRef = useModalRef(showSettingsReset);
  return (
    <header className="top-0 left-0 right-0 grid grid-cols-[1fr_auto_1fr] items-center justify-between h-10 max-w-full">
      <div className="flex px-3 items-center gap-1">
        <img src="/zmk.svg" alt="ZMK Logo" className="h-8 rounded" />
        <p>Studio</p>
      </div>
      <GenericModal ref={showSettingsRef} className="max-w-[50vw]">
        <h2 className="my-2 text-lg">Restore Stock Settings</h2>
        <div>
          <p>
            Settings reset will remove any customizations previously made in ZMK
            Studio and restore the stock keymap
          </p>
          <p>Continue?</p>
          <div className="flex justify-end my-2 gap-3">
            <Button
              className="rounded bg-base-200 hover:bg-base-300 px-3 py-2"
              onPress={() => setShowSettingsReset(false)}
            >
              Cancel
            </Button>
            <Button
              className="rounded bg-base-200 hover:bg-base-300 disabled:opacity-50 px-3 py-2"
              isDisabled={busy}
              onPress={() => {
                setShowSettingsReset(false);
                onResetSettings?.();
              }}
            >
              Restore Stock Settings
            </Button>
          </div>
        </div>
      </GenericModal>
      <MenuTrigger onOpenChange={(open) => open && onMenuOpened?.()}>
        <Button
          className="text-center rac-disabled:opacity-0 hover:bg-base-300 transition-all duration-100 p-1 pl-2 rounded-lg"
          isDisabled={!connectedDeviceLabel}
        >
          {connectedDeviceLabel}
          <ChevronDown className="inline-block w-4" />
        </Button>
        <Popover>
          <Menu className="shadow-md rounded bg-base-100 text-base-content cursor-pointer overflow-hidden">
            <MenuItem
              className="px-2 py-1 hover:bg-base-200"
              onAction={onDisconnect}
            >
              Disconnect
            </MenuItem>
            <MenuItem
              className="px-2 py-1 hover:bg-base-200 rac-disabled:opacity-50"
              isDisabled={busy}
              onAction={onUpdateFirmware}
            >
              Firmware update…
            </MenuItem>
            <MenuItem
              className="px-2 py-1 hover:bg-base-200 rac-disabled:opacity-50"
              isDisabled={busy || !canBackUp}
              onAction={onBackUp}
            >
              Back up…
            </MenuItem>
            <MenuItem
              className="px-2 py-1 hover:bg-base-200 rac-disabled:opacity-50"
              isDisabled={busy || !canBackUp}
              onAction={onRestoreBackup}
            >
              Restore from backup…
            </MenuItem>
            <MenuItem
              className="px-2 py-1 hover:bg-base-200"
              onAction={onChangeBackupFolder}
            >
              Backup folder…
            </MenuItem>
            <MenuItem
              className="px-2 py-1 hover:bg-base-200 rac-disabled:opacity-50"
              isDisabled={busy}
              onAction={() => setShowSettingsReset(true)}
            >
              Restore Stock Settings
            </MenuItem>
            <Collection items={halves}>
              {(half) => (
                <MenuItem
                  className="px-2 py-1 hover:bg-base-200 rac-disabled:opacity-50"
                  isDisabled={!half.connected || !half.canRestart}
                  onAction={() => onRestart?.(half)}
                >
                  Restart {half.name} half to bootloader
                </MenuItem>
              )}
            </Collection>
          </Menu>
        </Popover>
      </MenuTrigger>
      <div className="flex justify-end gap-1 px-2">
        {onUndo && (
          <Tooltip label="Undo">
            <Button
              className="flex items-center justify-center p-1.5 rounded enabled:hover:bg-base-300 disabled:opacity-50"
              isDisabled={!canUndo}
              {...DROPS_DRAFT}
              onPress={onUndo}
            >
              <Undo2 className="inline-block w-4 mx-1" aria-label="Undo" />
            </Button>
          </Tooltip>
        )}

        {onRedo && (
          <Tooltip label="Redo">
            <Button
              className="flex items-center justify-center p-1.5 rounded enabled:hover:bg-base-300 disabled:opacity-50"
              isDisabled={!canRedo}
              {...DROPS_DRAFT}
              onPress={onRedo}
            >
              <Redo2 className="inline-block w-4 mx-1" aria-label="Redo" />
            </Button>
          </Tooltip>
        )}
        <Tooltip label="Save">
          <Button
            className="flex items-center justify-center p-1.5 rounded enabled:hover:bg-base-300 disabled:opacity-50"
            isDisabled={!unsaved || busy}
            onPress={onSave}
          >
            <Save className="inline-block w-4 mx-1" aria-label="Save" />
          </Button>
        </Tooltip>
        <Tooltip label="Discard">
          <Button
            className="flex items-center justify-center p-1.5 rounded enabled:hover:bg-base-300 disabled:opacity-50"
            onPress={onDiscard}
            isDisabled={!unsaved || busy}
          >
            <Trash2 className="inline-block w-4 mx-1" aria-label="Discard" />
          </Button>
        </Tooltip>
      </div>
    </header>
  );
};
