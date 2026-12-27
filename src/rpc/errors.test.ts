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
    [
      StorageState.STORAGE_MARKER_UNREADABLE,
      "its factory reset marker could not be read or written",
    ],
  ])("gives the reason for storage state %s", (state, reason) => {
    expect(
      saveErrorText(SaveChangesErrorCode.SAVE_CHANGES_ERR_GENERIC, state)
    ).toBe(
      `The keyboard's settings storage cannot be used (${reason}), so nothing was saved. Restart the keyboard first, and clear the storage with Restore Stock Settings only if that does not help.`
    );
  });

  it("asks for the newer firmware when that one wrote the settings", () => {
    expect(
      saveErrorText(
        SaveChangesErrorCode.SAVE_CHANGES_ERR_GENERIC,
        StorageState.STORAGE_NEWER_FORMAT
      )
    ).toBe(
      "The keyboard's settings storage cannot be used (it was written by a newer firmware), so nothing was saved. Install the newer firmware again to use the saved settings, or clear the storage with Restore Stock Settings."
    );
  });

  it("does not claim that nothing was saved when the storage is damaged", () => {
    expect(
      saveErrorText(
        SaveChangesErrorCode.SAVE_CHANGES_ERR_GENERIC,
        StorageState.STORAGE_CORRUPT
      )
    ).toBe(
      "The keyboard's settings storage cannot be used (it is damaged), so the save may not have worked. Restart the keyboard and check your settings. If the storage still cannot be used, clear it with Restore Stock Settings."
    );
  });
});

describe("noFirstAnswerText", () => {
  it("tells how to use the other connection", () => {
    expect(noFirstAnswerText(false)).toContain("switch the output to USB");
    expect(noFirstAnswerText(true)).toBe(
      "The keyboard did not answer. If it is connected by USB, choose the USB device or switch the output to Bluetooth."
    );
  });
});
