import { localTime } from "../backup/texts";
import type {
  BoardFirmware,
  BoardHalf,
  FirmwareChoice,
  FirmwareIdentity,
  FirmwareRefusal,
} from "./firmwareTypes";
import {
  currentHalf,
  type FlowState,
  type HalfResult,
  type RetryReason,
  type Run,
} from "./flow";
import type { FirmwareComparison } from "./version";

export const WAIT_FOR_COPY_TEXT =
  "The firmware copy is running. Wait until it is done.";

export const UPDATE_LOST_TEXT =
  "The connection was lost. No firmware was copied.";

export const BACKUP_UNSUPPORTED_TEXT =
  "The firmware on the keyboard cannot make one yet.";

export const NO_FIRMWARE_FOR_KEYBOARD_TEXT =
  "This app has no firmware for this keyboard.";

export const NO_BUNDLED_FIRMWARE_TEXT =
  "This app build carries no firmware. Choose a file.";

const PERMISSION_TEXT =
  "macOS blocked access to the drive. Allow ZMK Studio under System Settings, Privacy & Security, Files and Folders (Removable Volumes), then choose Try again.";

export const capitalize = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

// Keep the system's own full stop from doubling
const trimEnd = (text: string) => text.replace(/\.$/, "");

export function versionText({ builtAt, buildId }: FirmwareIdentity): string {
  const { day, time } = localTime(new Date(builtAt * 1000));

  return `${day} ${time.slice(0, 2).join(":")} (${buildId})`;
}

const NOTICE_TEXTS: Record<FirmwareComparison, string | undefined> = {
  behind: "The keyboard's firmware is older than this app's.",
  release1:
    "The keyboard runs release 1 firmware. Update it to use backup and restore.",
  different: "The keyboard's firmware differs from this app's.",
  newer: "The keyboard's firmware is newer than this app's. Update the app.",
  same: undefined,
  foreign: undefined,
};

export const noticeText = (comparison: FirmwareComparison) =>
  NOTICE_TEXTS[comparison];

const REFUSAL_TEXTS: Record<FirmwareRefusal, string> = {
  not_uf2: "This is not a firmware file (UF2).",
  other_keyboard: "This firmware is for another keyboard.",
  wrong_halves: "This file does not hold the firmware of both halves.",
  damaged: "This firmware file is damaged or incomplete.",
  reaches_settings:
    "This firmware would overwrite the keyboard's saved settings. It was not built for this app.",
  no_identity:
    "This is not firmware of this app. It may be MoErgo's firmware, a Layout Editor build or release 1. Copy such a file to the bootloader drive by hand.",
  mixed_builds: "The two halves in this file come from different builds.",
  not_studio:
    "This firmware has no ZMK Studio support, so the app could not connect afterwards. Copy it by hand if you want it.",
};

// Tell why a file is not used
export const choiceProblemText = (
  choice: Exclude<FirmwareChoice, { status: "chosen" }>
) =>
  choice.status === "refused"
    ? `${choice.fileName}: ${REFUSAL_TEXTS[choice.code]}`
    : `${choice.fileName} could not be read: ${trimEnd(choice.text)}.`;

export const otherBoardText = (board: string) =>
  `This firmware is for the ${board}, not for this keyboard.`;

export const findHalf = (
  board: BoardFirmware,
  id: number
): BoardHalf | undefined => board.halves.find((half) => half.id === id);

export const halfName = (board: BoardFirmware, id: number): string =>
  findHalf(board, id)?.name ?? `${id}`;

function resultText(result: HalfResult, target: FirmwareIdentity): string {
  switch (result.kind) {
    case "not_updated":
      return "not updated.";
    case "already_current":
      return "already had this version.";
    case "copied":
      if (result.synced) {
        return result.connectedAgain
          ? "copied completely, connected again."
          : "copied completely.";
      }

      // A cable between the halves can fake the gap, so do not call this one complete
      return result.connectedAgain
        ? "copied, connected again."
        : "copied, but the drive did not confirm the end. If the half does not work, run the update again.";
    case "stopped":
      return "the copy stopped before the end. The half needs a full copy.";
    case "unconfirmed":
      return "the copy could not be confirmed. If the half does not work, run the update again.";
    case "checked":
      return `${versionText(target)}, checked.`;
  }
}

// Tell how far each half got
export const resultLines = ({ plan, results }: Run): string[] =>
  plan.board.flashOrder.map(
    (id) =>
      `${capitalize(halfName(plan.board, id))} half: ${resultText(results[id], plan.target)}`
  );

export const stoppedText = (run: Run) =>
  ["Update stopped.", ...resultLines(run), "Run the update again."].join(" ");

export const inBootloaderText = ({ plan }: Run, half: number) =>
  `The ${halfName(plan.board, half)} half may still be in its bootloader. Switch it off and on again.`;

// Tell how to start the bootloader by hand
function waysText(run: Run, { id, firmwareKeys, bootloaderKeys }: BoardHalf) {
  const isFirmwareExpectedToWork =
    run.plan.mode === "normal" && !run.unsure.includes(id);

  return isFirmwareExpectedToWork
    ? `${firmwareKeys} If that does nothing: ${bootloaderKeys}`
    : bootloaderKeys;
}

function waitText(
  state: FlowState & { phase: "wait_drive" },
  half: BoardHalf
): string {
  const { run, problem, otherHalf, reason } = state;
  const { board } = run.plan;
  const { name, volume, bootloaderKeys } = half;
  const ways = waysText(run, half);

  switch (problem) {
    case "two":
      return `Two drives named ${volume} are connected. Unplug the keyboard that is not being updated.`;
    case "foreign":
      return `The drive ${volume} does not belong to a ${board.name} ${name} half. Nothing was copied.`;
    case "unreadable":
      return `The drive ${volume} cannot be read. Unplug the half and start its bootloader again. ${bootloaderKeys}`;
  }

  if (otherHalf !== undefined) {
    return `The ${halfName(board, otherHalf)} half is in its bootloader, not the ${name} half.`;
  }

  switch (reason) {
    case "no_usb":
      return `Connect the ${name} half to this Mac with a USB cable and choose Try again. Or: ${ways}`;
    case "not_linked":
      return `The ${name} half is not connected to the other half, so the app cannot restart it. Connect it to this Mac with a USB cable. ${bootloaderKeys}`;
    case "locked":
      return `The keyboard is locked. Press its Studio unlock key and choose Try again. Or: ${ways}`;
    case "refused":
      return `The app could not restart the ${name} half. Connect it with a USB cable. ${ways}`;
    case "no_drive":
      return `The ${name} half did not show up as a drive. It needs a USB data cable to this Mac. Plug the cable into the ${name} half. ${ways}`;
    case "no_connection": {
      const isAfterAnother = Object.entries(run.results).some(
        ([id, { kind }]) =>
          Number(id) !== half.id &&
          kind !== "not_updated" &&
          kind !== "already_current"
      );

      return isAfterAnother
        ? `Now the ${name} half. Move the cable to it. ${ways}`
        : `Connect the ${name} half to this Mac with a USB cable. ${ways}`;
    }
  }
}

function retryText(
  reason: RetryReason,
  { name, bootloaderKeys }: BoardHalf
): string {
  const needsFullCopy = `The half needs a full copy. If its drive is still there, choose Try again. If not: ${bootloaderKeys} Then choose Try again.`;
  const uncheckedText = `The app could not check whether the ${name} half has restarted.`;

  switch (reason.kind) {
    case "permission_denied":
      return PERMISSION_TEXT;
    case "drive_changed":
      return `The drive of the ${name} half is gone or is another one. Nothing was copied. ${bootloaderKeys} Then choose Try again.`;
    case "create_failed":
      return `The firmware file could not be created on the drive: ${trimEnd(reason.text)}. Choose Try again.`;
    case "rejected":
      return `The copy could not start: ${trimEnd(reason.text)}. Choose Try again.`;
    case "interrupted":
      return `The copy to the ${name} half stopped at ${reason.percent} %: ${trimEnd(reason.text)}. ${needsFullCopy}`;
    case "end_failed":
      return reason.seen
        ? `The copy to the ${name} half stopped at the end. ${needsFullCopy}`
        : `The copy to the ${name} half stopped at the end. ${uncheckedText} ${needsFullCopy}`;
    case "still_there":
      return reason.seen
        ? `The ${name} half did not restart after the copy. Choose Try again to copy once more.`
        : `${uncheckedText} Choose Try again to copy once more.`;
  }
}

function currentHalfLines(
  state: Extract<FlowState, { run: Run }>,
  half: BoardHalf
): string[] {
  const { name } = half;
  const { board, appHalf } = state.run.plan;

  switch (state.phase) {
    case "foreign":
      return [
        `${
          state.known
            ? `A ${name} half is in its bootloader, but this keyboard reports its ${name} half as running.`
            : `A ${name} half is in its bootloader. The app could not ask the keyboard whether its ${name} half is running.`
        } Unplug the other keyboard. If the drive is this keyboard's, unplug the cable between the halves. Then choose Try again.`,
      ];
    case "restarting":
      return [
        half.id === appHalf
          ? `Restarting the ${name} half…`
          : `Restarting the ${name} half… If it has no USB cable to this Mac, move the cable to it now.`,
      ];
    case "wait_drive":
      return [waitText(state, half)];
    case "writing":
      // Do not warn against the cable when unplugging is the way out
      return state.isStalled
        ? [
            `Copying the firmware to the ${name} half… ${state.percent} %.`,
            `The copy does not go on. If this does not change, unplug the ${name} half. That stops the copy.`,
          ]
        : [
            `Copying the firmware to the ${name} half… ${state.percent} %. Do not unplug the cable.`,
          ];
    case "retry":
      return [retryText(state.reason, half)];
    case "ask_uncertain":
      return [
        `The copy to the ${name} half ended early, and the app cannot confirm it.`,
      ];
    case "wait_back":
      return [
        `Waiting for the ${name} half to connect to the ${halfName(board, appHalf)} half…`,
      ];
    case "ask_back":
      return [
        `${
          state.known
            ? `The ${name} half has not connected to the ${halfName(board, appHalf)} half yet.`
            : `The app could not check whether the ${name} half has connected.`
        } Check that it is switched on.`,
      ];
    default:
      return [];
  }
}

// Get what the dialog says after the start screen, one paragraph per text
export function flowLines(state: Extract<FlowState, { run: Run }>): string[] {
  const { run } = state;
  const { appHalf, board, mode, target } = run.plan;
  const appHalfName = halfName(board, appHalf);

  switch (state.phase) {
    case "ask_older":
      return [
        "This firmware is older than the keyboard's. Settings saved by the newer firmware may not load.",
      ];
    case "guard":
      return ["Checking for unsaved changes…"];
    case "backup":
      return ["Making a backup…"];
    case "ask_no_backup":
      return [
        state.reason === undefined
          ? "There is no connection to the keyboard, so no backup can be made. Update without a backup?"
          : `No backup could be made: ${state.reason} Update without a backup?`,
      ];
    case "enter":
      return ["Checking the drive…"];
    case "wait_gone":
      return ["Finishing…"];
    case "reconnect":
      return [
        `Waiting for the keyboard… If you moved the cable, plug it into the ${appHalfName} half again.`,
      ];
    case "done":
      return mode === "rescue"
        ? [
            ...resultLines(run),
            "Connect to the keyboard to check its version.",
          ]
        : ["Update done.", ...resultLines(run)];
    case "failed":
      return [
        state.reason.kind === "timeout"
          ? `The keyboard has not come back. Check that the ${appHalfName} half is switched on, then connect. The app compares the version when it connects.`
          : `The ${appHalfName} half reports ${
              state.reason.reported
                ? versionText(state.reason.reported)
                : "no version"
            }, not ${versionText(target)}, so the copy did not take effect. Run the update again.`,
        ...resultLines(run),
      ];
    default: {
      const half = findHalf(board, currentHalf(run));

      return half ? currentHalfLines(state, half) : [];
    }
  }
}

// Get what happened before the present step and still matters
export function flowNotes(state: Extract<FlowState, { run: Run }>): string[] {
  const { backup, plan, results } = state.run;
  const isEnded = state.phase === "done" || state.phase === "failed";
  const notes: string[] = [];

  if (backup && state.phase !== "ask_no_backup") {
    notes.push(
      `${backup.complete ? "Backup" : "Incomplete backup"} saved to ${backup.path}.`
    );
  }

  if (!isEnded) {
    for (const id of plan.board.flashOrder) {
      const result = results[id];
      if (result.kind === "copied" && result.connectedAgain) {
        notes.push(
          `The ${halfName(plan.board, id)} half is connected again.`
        );
      }
    }
  }

  return notes;
}
