// Describe the answers of the desktop side about firmware. Keep this file free of imports, since the update flow uses it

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

export type FirmwareWriteResult =
  // Without synced the drive took every byte but did not confirm the end
  | { status: "complete"; synced: boolean }
  | { status: "last_write_failed" }
  | { status: "interrupted"; written: number; total: number; text: string }
  | { status: "create_failed"; text: string }
  | { status: "permission_denied" }
  | { status: "drive_changed" };
