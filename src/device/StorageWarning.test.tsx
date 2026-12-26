// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  Info,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { StorageWarning } from "./StorageWarning";

const show = (
  info: Partial<Info> | null | undefined,
  savedSettingsUnsure = false
) => {
  render(
    <StorageWarning
      settingsInfo={info && Info.fromPartial(info)}
      savedSettingsUnsure={savedSettingsUnsure}
    />
  );
  return screen.queryByRole("alert")?.textContent;
};

const RESTART =
  "Restart the keyboard first, and clear the storage with Restore Stock Settings only if that does not help.";

describe("StorageWarning", () => {
  it.each([
    [
      StorageState.STORAGE_MOUNT_FAILED,
      `The keyboard's settings storage cannot be used (it could not be opened), so changes cannot be saved. The keyboard may be using its built-in keymap instead of your saved settings. Your saved settings were not deleted. ${RESTART}`,
    ],
    [
      StorageState.STORAGE_NEWER_FORMAT,
      "The keyboard's settings storage cannot be used (it was written by a newer firmware), so changes cannot be saved. The keyboard may be using its built-in keymap instead of your saved settings. Your saved settings were not deleted. Install the newer firmware again to use the saved settings, or clear the storage with Restore Stock Settings.",
    ],
    [
      StorageState.STORAGE_CORRUPT,
      `The keyboard's settings storage cannot be used (it is damaged), so changes cannot be saved. The keyboard may be using its built-in keymap instead of your saved settings. Your saved settings were not deleted. ${RESTART}`,
    ],
    [
      StorageState.STORAGE_MARKER_UNREADABLE,
      `The keyboard's settings storage cannot be used (its factory reset marker could not be read or written), so changes cannot be saved. The keyboard may be using its built-in keymap instead of your saved settings. ${RESTART}`,
    ],
    [
      99 as StorageState,
      `The keyboard's settings storage cannot be used (the reason is unknown), so changes cannot be saved. The keyboard may be using its built-in keymap instead of your saved settings. Your saved settings were not deleted. ${RESTART}`,
    ],
  ])("explains state %s and cannot be dismissed", (storageState, text) => {
    expect(show({ storageState })).toBe(text);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("tells what ends the use of unsaved changes", () => {
    expect(
      show({ storageState: StorageState.STORAGE_CORRUPT, unsaved: true })
    ).toBe(
      `The keyboard's settings storage cannot be used (it is damaged), so changes cannot be saved. The current settings stay until the keyboard restarts or you discard, and Discard loads the built-in keymap. Your saved settings were not deleted. ${RESTART}`
    );
  });

  it("does not promise that the saved settings are there after a restore was tried", () => {
    expect(
      show({ storageState: StorageState.STORAGE_MOUNT_FAILED }, true)
    ).toBe(
      `The keyboard's settings storage cannot be used (it could not be opened), so changes cannot be saved. The keyboard may be using its built-in keymap instead of your saved settings. ${RESTART}`
    );
  });

  it.each([
    ["ready", { storageState: StorageState.STORAGE_READY }],
    ["not known", undefined],
    ["not reported by the firmware", null],
  ])("shows nothing when the state is %s", (_name, info) => {
    expect(show(info)).toBeUndefined();
  });
});
