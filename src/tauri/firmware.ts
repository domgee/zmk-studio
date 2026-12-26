import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface FirmwareIdentity {
  buildId: string;
  // Seconds since 1970 in UTC
  builtAt: number;
  variant: string;
  board: string;
}

export interface BoardHalf {
  id: number;
  name: string;
  // The name of the drive its bootloader shows
  volume: string;
  // How to start the bootloader with working firmware, and the way that always works
  firmwareKeys: string;
  bootloaderKeys: string;
}

export interface BoardFirmware {
  board: string;
  name: string;
  // The ids of the halves in the order to write them
  flashOrder: number[];
  halves: BoardHalf[];
  // The firmware in this app. Null when the app was built without it
  firmware: FirmwareIdentity | null;
}

export type FirmwareRefusal =
  | "not_uf2"
  | "other_keyboard"
  | "wrong_halves"
  | "damaged"
  | "reaches_settings"
  | "no_identity"
  | "mixed_builds"
  | "not_studio";

export type FirmwareChoice =
  | {
      status: "chosen";
      fileName: string;
      board: string;
      identity: FirmwareIdentity;
    }
  | { status: "refused"; fileName: string; code: FirmwareRefusal }
  | { status: "failed"; fileName: string; text: string };

export interface DriveScan {
  board: string;
  half: number;
  status:
    | "none"
    | "one"
    | "two"
    | "foreign"
    | "unreadable"
    | "permission_denied";
  // Set only when exactly one drive was found
  driveId: string | null;
}

export interface FirmwareWrite {
  board: string;
  half: number;
  driveId: string;
  // Write the file the user chose instead of the firmware in the app
  useChosen: boolean;
  // The build the user saw. Another one is refused
  buildId: string;
}

export type FirmwareWriteResult =
  // Without synced the drive took every byte but did not confirm the end
  | { status: "complete"; synced: boolean }
  | { status: "last_write_failed" }
  | { status: "interrupted"; written: number; total: number; text: string }
  | { status: "create_failed"; text: string }
  | { status: "permission_denied" }
  | { status: "drive_changed" };

export interface FirmwareWriteProgress {
  half: number;
  written: number;
  total: number;
}

// Get the boards this app knows, with the firmware it carries for them
export const readFirmwareInfo = () => invoke<BoardFirmware[]>("firmware_info");

// Let the user choose a firmware file. Get null when the user cancels
export const chooseFirmwareFile = () =>
  invoke<FirmwareChoice | null>("firmware_choose_file");

export const clearChosenFirmware = () => invoke<null>("firmware_clear_chosen");

// Look once for bootloader drives. Wait for the answer before the next scan, since macOS can ask the user first
export const scanDrives = () => invoke<DriveScan[]>("firmware_scan_drives");

// Copy the firmware of one half to its drive. A rejection means that nothing was copied
export const writeFirmware = (write: FirmwareWrite) =>
  invoke<FirmwareWriteResult>("firmware_write", { ...write });

export const onFirmwareWriteProgress = (
  listener: (progress: FirmwareWriteProgress) => void
): Promise<UnlistenFn> =>
  listen<FirmwareWriteProgress>("firmware_write_progress", (event) =>
    listener(event.payload)
  );
