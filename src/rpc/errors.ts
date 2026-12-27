import {
  ErrorConditions,
  MetaError,
  NoResponseError,
  RpcTimeoutError,
} from "@zmkfirmware/zmk-studio-ts-client";
import { SaveChangesErrorCode } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  type Info,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";

export const LOST_CONNECTION_TEXT =
  "The connection to the keyboard was lost. Unsaved changes stay active on the keyboard until it loses power or restarts. Connect again to save or discard them.";

export const LAYER_REFUSED_TEXT =
  "The keyboard refused to remove this layer. The default layer must stay.";

export const LAYER_GONE_TEXT = "The layer is not in the keymap anymore.";

export const LAYER_REUSED_TEXT =
  "The keyboard reused a removed layer for the new one. The undo history was cleared.";

// An error whose message is written for the user
export class UserError extends Error {}

// The connection was closed before the answer was used. Whoever closed it tells the user
export class ConnectionClosedError extends Error {
  constructor() {
    super("The connection is closed");
  }
}

// The request did not reach the keyboard, or its answer did not arrive intact
export class TransportError extends Error {
  // The ts-client throws this text when the answer belongs to another request
  readonly wrongAnswer: boolean;

  constructor(readonly reason: unknown) {
    super(`Transport error: ${reason}`);
    this.wrongAnswer = reason === "Mismatch request IDs";
  }
}

// Tell whether an error means that the connection cannot be used anymore
export const isConnectionGone = (e: unknown): boolean =>
  e instanceof ConnectionClosedError ||
  e instanceof TransportError ||
  e instanceof RpcTimeoutError;

// Get the text to show for an error, or undefined when the user already knows
export function errorText(e: unknown): string | undefined {
  if (e instanceof ConnectionClosedError) {
    return undefined;
  }

  if (e instanceof UserError) {
    return e.message;
  }

  if (e instanceof RpcTimeoutError) {
    return "The keyboard did not answer. The connection was closed.";
  }

  if (e instanceof TransportError) {
    return e.wrongAnswer
      ? "The keyboard gave an unexpected answer. The connection was closed."
      : LOST_CONNECTION_TEXT;
  }

  if (e instanceof MetaError) {
    switch (e.condition) {
      case ErrorConditions.UNLOCK_REQUIRED:
        return "The keyboard is locked. Press its Studio unlock key.";
      case ErrorConditions.MSG_DECODE_FAILED:
        return "The keyboard could not read the request. Try again.";
      case ErrorConditions.RPC_NOT_FOUND:
        return "This keyboard's firmware does not support the request.";
      default:
        return "The keyboard could not carry out the request.";
    }
  }

  if (e instanceof NoResponseError) {
    return "The keyboard gave no result for the request.";
  }

  // The Tauri side rejects with a plain text
  return `Something went wrong: ${e instanceof Error ? e.message : e}`;
}

export function noFirstAnswerText(isWireless: boolean): string {
  return isWireless
    ? "The keyboard did not answer. If it is connected by USB, choose the USB device or switch the output to Bluetooth."
    : "The keyboard did not answer. If its output is set to Bluetooth, connect over Bluetooth or switch the output to USB.";
}

const STORAGE_REASONS: Partial<Record<StorageState, string>> = {
  [StorageState.STORAGE_MOUNT_FAILED]: "it could not be opened",
  [StorageState.STORAGE_NEWER_FORMAT]: "it was written by a newer firmware",
  [StorageState.STORAGE_CORRUPT]: "it is damaged",
  [StorageState.STORAGE_MARKER_UNREADABLE]:
    "its factory reset marker could not be read or written",
};

// The firmware can know states that this app does not
export const storageProblem = (state: StorageState) =>
  `The keyboard's settings storage cannot be used (${
    STORAGE_REASONS[state] ?? "the reason is unknown"
  })`;

// Name the reset last, since it is the only step that deletes something
export const storageAdvice = (state: StorageState) =>
  state === StorageState.STORAGE_NEWER_FORMAT
    ? "Install the newer firmware again to use the saved settings, or clear the storage with Restore Stock Settings."
    : "Restart the keyboard first, and clear the storage with Restore Stock Settings only if that does not help.";

export function storageWarningText(
  { storageState, unsaved }: Pick<Info, "storageState" | "unsaved">,
  savedSettingsUnsure: boolean
): string {
  const sentences = [
    `${storageProblem(storageState)}, so changes cannot be saved.`,
    unsaved
      ? "The current settings stay until the keyboard restarts or you discard, and Discard loads the built-in keymap."
      : "The keyboard may be using its built-in keymap instead of your saved settings.",
  ];

  // A restore that failed or was cut off can have deleted them, and the marker state can come from one before this connection
  if (
    !savedSettingsUnsure &&
    storageState !== StorageState.STORAGE_MARKER_UNREADABLE
  ) {
    sentences.push("Your saved settings were not deleted.");
  }

  return [...sentences, storageAdvice(storageState)].join(" ");
}

export function saveErrorText(
  code: SaveChangesErrorCode | undefined,
  storageState?: StorageState
): string {
  // The storage can break after the new settings were written
  if (storageState === StorageState.STORAGE_CORRUPT) {
    return `${storageProblem(storageState)}, so the save may not have worked. Restart the keyboard and check your settings. If the storage still cannot be used, clear it with Restore Stock Settings.`;
  }

  if (storageState) {
    return `${storageProblem(storageState)}, so nothing was saved. ${storageAdvice(storageState)}`;
  }

  if (code === SaveChangesErrorCode.SAVE_CHANGES_ERR_NO_SPACE) {
    return "There is not enough room on the keyboard to save. Nothing was saved, and your changes are still active.";
  }

  return "The keyboard could not save. Your changes are still active.";
}
