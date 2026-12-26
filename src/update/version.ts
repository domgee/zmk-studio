import type { FirmwareIdentity } from "./firmwareTypes";

// How the firmware of the keyboard relates to another build
export type FirmwareComparison =
  | "same"
  | "behind"
  | "newer"
  | "different"
  // Our firmware from before it reported an identity, which is older than every build with one
  | "release1"
  // No settings service, so not our firmware
  | "foreign";

export interface KeyboardInfo {
  firmware?: FirmwareIdentity;
}

// Compare the firmware of the keyboard with a build. The info is null when the keyboard has no settings service
export function compareFirmware(
  info: KeyboardInfo | null,
  target: FirmwareIdentity
): FirmwareComparison {
  if (!info) {
    return "foreign";
  }

  if (!info.firmware) {
    return "release1";
  }

  const { buildId, builtAt } = info.firmware;

  if (buildId === target.buildId) {
    return "same";
  }

  if (builtAt === target.builtAt) {
    return "different";
  }

  return builtAt < target.builtAt ? "behind" : "newer";
}
