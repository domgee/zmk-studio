import type { BoardFirmware, FirmwareIdentity } from "./firmwareTypes";
import type { Plan, UpdateMode } from "./flow";
import {
  capitalize,
  findHalf,
  halfName,
  NO_BUNDLED_FIRMWARE_TEXT,
  NO_FIRMWARE_FOR_KEYBOARD_TEXT,
  versionText,
} from "./texts";
import { compareFirmware, type KeyboardInfo } from "./version";

export interface ChosenFirmware {
  fileName: string;
  board: string;
  identity: FirmwareIdentity;
}

export interface StartInput {
  mode: UpdateMode;
  boards: BoardFirmware[];
  // What the keyboard reports. Null without a settings service, and undefined while it is not known
  info: KeyboardInfo | null | undefined;
  // The half that talks to the app
  appHalf: number;
  isWireless: boolean;
  chosen?: ChosenFirmware;
  // The keyboard the user picked, when the app cannot tell which one it is
  pickedBoard?: string;
}

export interface StartScreen {
  lines: string[];
  // Set when the user has to tell which keyboard it is
  boardChoices: BoardFirmware[];
  board?: BoardFirmware;
  canChooseFile: boolean;
  updateLabel: string;
  // Missing when there is nothing to install
  plan?: Plan;
}

// Get the board of the connected keyboard, or undefined when it is unknown to the app or not clear yet
export function findBoard(
  boards: BoardFirmware[],
  info: KeyboardInfo | null | undefined,
  pickedBoard?: string
): BoardFirmware | undefined {
  if (info?.firmware?.board) {
    return boards.find((b) => b.board === info.firmware?.board);
  }

  // Release 1 and a rescue report no board
  return boards.length === 1
    ? boards[0]
    : boards.find((b) => b.board === pickedBoard);
}

function keyboardLine(
  mode: UpdateMode,
  info: KeyboardInfo | null | undefined
): string {
  if (mode === "rescue") {
    return "No keyboard connected";
  }

  if (info === undefined) {
    return "Keyboard: version not known. Connect again if this does not change.";
  }

  if (info === null) {
    return "Keyboard: not firmware of this app";
  }

  return info.firmware
    ? `Keyboard: ${versionText(info.firmware)}`
    : "Keyboard: release 1 firmware, no version reported";
}

function cableLines(
  { mode, isWireless, appHalf }: StartInput,
  board: BoardFirmware
): string[] {
  const name = (id: number) => halfName(board, id);

  if (mode === "rescue") {
    return [
      "Start the bootloader of the half to update:",
      ...board.flashOrder.map(
        (id) =>
          `${capitalize(name(id))} half: ${findHalf(board, id)?.bootloaderKeys}`
      ),
      `The app copies the firmware to the ${board.name} half it finds in its bootloader, so unplug other keyboards.`,
    ];
  }

  const others = board.flashOrder.filter((id) => id !== appHalf);

  if (others.length === 0) {
    return ["Connect the keyboard to this Mac with a USB cable."];
  }

  return [
    isWireless
      ? `Connect the ${name(others[0])} half to this Mac with a USB cable. The app tells you when the ${name(appHalf)} half needs one.`
      : `Connect both halves to this Mac with USB cables. With one cable, leave it in the ${name(appHalf)} half and choose Update. The app tells you when to move it.`,
  ];
}

// Work out what the start screen shows and what its Update button would do
export function describeStart(input: StartInput): StartScreen {
  const { mode, boards, info, appHalf, chosen, pickedBoard } = input;
  const isConnected = mode === "normal";
  const screen: StartScreen = {
    lines: [keyboardLine(mode, info)],
    boardChoices: [],
    canChooseFile: false,
    updateLabel: "Update",
  };

  if (isConnected && info === undefined) {
    return screen;
  }

  const isUnknownBoard =
    isConnected &&
    (info === null ||
      (!!info?.firmware?.board && !findBoard(boards, info)));

  if (boards.length === 0 || isUnknownBoard) {
    screen.lines.push(NO_FIRMWARE_FOR_KEYBOARD_TEXT);
    return screen;
  }

  screen.canChooseFile = true;
  if (!info?.firmware?.board && boards.length > 1) {
    screen.boardChoices = boards;
  }

  const board = findBoard(boards, info, pickedBoard);
  if (!board) {
    screen.lines.push("Choose which keyboard to update.");
    return screen;
  }

  screen.board = board;

  const target = chosen?.identity ?? board.firmware;
  if (!target) {
    screen.lines.push(NO_BUNDLED_FIRMWARE_TEXT);
    return screen;
  }

  screen.lines.push(
    `${chosen ? chosen.fileName : "This app"}: ${versionText(target)}`
  );

  const comparison =
    isConnected && info ? compareFirmware(info, target) : undefined;
  const isAppHalfCurrent = comparison === "same";

  if (isAppHalfCurrent) {
    const others = board.flashOrder
      .filter((id) => id !== appHalf)
      .map((id) => halfName(board, id))
      .join(" and ");

    if (!others) {
      screen.lines.push("The keyboard has this version.");
      return screen;
    }

    screen.lines.push(
      `The ${halfName(board, appHalf)} half has this version. The ${others} half cannot report its version.`
    );
    screen.updateLabel = `Update the ${others} half`;
  }

  screen.lines.push(...cableLines(input, board));
  screen.plan = {
    mode,
    board,
    appHalf,
    target,
    useChosen: !!chosen,
    isOlder: comparison === "newer",
    isAppHalfCurrent,
  };

  return screen;
}
