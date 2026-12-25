import { describe, expect, it } from "vitest";
import {
  ErrorConditions,
  MetaError,
  RpcTimeoutError,
} from "@zmkfirmware/zmk-studio-ts-client";
import { SaveChangesErrorCode } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import { StorageState } from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  ConnectionClosedError,
  errorText,
  LOST_CONNECTION_TEXT,
  noFirstAnswerText,
  saveErrorText,
  TransportError,
  UserError,
} from "./errors";

describe("errorText", () => {
  it.each([
    [
      new MetaError(ErrorConditions.UNLOCK_REQUIRED),
      "The keyboard is locked. Press its Studio unlock key.",
    ],
    [
      new MetaError(ErrorConditions.MSG_DECODE_FAILED),
      "The keyboard could not read the request. Try again.",
    ],
    [
      new RpcTimeoutError(10),
      "The keyboard did not answer. The connection was closed.",
    ],
    [new TransportError("Not connected"), LOST_CONNECTION_TEXT],
    [new UserError("Refused"), "Refused"],
    ["Failed to open", "Something went wrong: Failed to open"],
    // The one who closed the connection has told the user
    [new ConnectionClosedError(), undefined],
  ])("maps %s", (e, text) => {
    expect(errorText(e)).toBe(text);
  });
});

describe("saveErrorText", () => {
  it("names a full storage", () => {
    expect(
      saveErrorText(
        SaveChangesErrorCode.SAVE_CHANGES_ERR_NO_SPACE,
        StorageState.STORAGE_READY
      )
    ).toBe(
      "There is not enough room on the keyboard to save. Nothing was saved, and your changes are still active."
    );
  });

  it.each([
    [StorageState.STORAGE_MOUNT_FAILED, "it could not be opened"],
    [StorageState.STORAGE_NEWER_FORMAT, "it was written by a newer firmware"],
    [StorageState.STORAGE_CORRUPT, "it is damaged"],
    [
      StorageState.STORAGE_MARKER_UNREADABLE,
      "its factory reset marker could not be read or written",
    ],
  ])("gives the reason for storage state %s", (state, reason) => {
    expect(
      saveErrorText(SaveChangesErrorCode.SAVE_CHANGES_ERR_GENERIC, state)
    ).toBe(
      `The keyboard's settings storage cannot be used (${reason}). Nothing was saved. Restore Stock Settings repairs it and removes all saved settings.`
    );
  });
});

describe("noFirstAnswerText", () => {
  it("mentions the output only over USB", () => {
    expect(noFirstAnswerText(false)).toContain("switch the output to USB");
    expect(noFirstAnswerText(true)).toBe("The keyboard did not answer.");
  });
});
