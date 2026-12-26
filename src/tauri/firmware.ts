import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import type {
  BoardFirmware,
  DriveScan,
  FirmwareChoice,
  FirmwareWriteResult,
} from "../update/firmwareTypes";

export interface FirmwareWrite {
  board: string;
  half: number;
  driveId: string;
  // Write the file the user chose instead of the firmware in the app
  useChosen: boolean;
  // The build the user saw. Another one is refused
  buildId: string;
}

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
