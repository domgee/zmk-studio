import type { BoardFirmware, FirmwareIdentity } from "../update/firmwareTypes";
import type { Plan } from "../update/flow";

export const TARGET: FirmwareIdentity = {
  buildId: "aaaaaaaa.bbbbbbbb.cccccccc",
  builtAt: 1_800_000_000,
  variant: "studio",
  board: "testboard",
};

// Describe a keyboard whose names and keys differ from those of the real ones
export const testBoard = (): BoardFirmware => ({
  board: "testboard",
  name: "Test Board",
  flashOrder: [1, 0],
  halves: [
    {
      id: 0,
      name: "main",
      volume: "MAINBOOT",
      firmwareKeys: "Press A.",
      bootloaderKeys: "Hold B and switch the main half on.",
    },
    {
      id: 1,
      name: "side",
      volume: "SIDEBOOT",
      firmwareKeys: "Press C.",
      bootloaderKeys: "Hold D and switch the side half on.",
    },
  ],
  firmware: TARGET,
});

export const testPlan = (changes: Partial<Plan> = {}): Plan => ({
  mode: "normal",
  board: testBoard(),
  appHalf: 0,
  target: TARGET,
  useChosen: false,
  isOlder: false,
  isAppHalfCurrent: false,
  ...changes,
});
