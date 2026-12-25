// @vitest-environment jsdom
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  Info,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { StorageWarning } from "./StorageWarning";

const show = (info: Partial<Info> | null | undefined) => {
  render(<StorageWarning settingsInfo={info && Info.fromPartial(info)} />);
  return screen.queryByRole("alert")?.textContent;
};

const RESTART =
  "Restart the keyboard first. If that does not help, Restore Stock Settings clears the storage.";

describe("StorageWarning", () => {
  it.each([
    [
      StorageState.STORAGE_MOUNT_FAILED,
      `The keyboard's settings storage cannot be used (it could not be opened). The saved settings could not be read, so the keyboard uses its built-in keymap. Changes cannot be saved. Your saved settings were not deleted. ${RESTART}`,
    ],
    [
      StorageState.STORAGE_NEWER_FORMAT,
      "The keyboard's settings storage cannot be used (it was written by a newer firmware). The saved settings could not be read, so the keyboard uses its built-in keymap. Changes cannot be saved. Your saved settings were not deleted. Install the newer firmware again to use the saved settings. Restore Stock Settings clears the storage instead.",
    ],
    [
      StorageState.STORAGE_CORRUPT,
      `The keyboard's settings storage cannot be used (it is damaged). The saved settings could not be read, so the keyboard uses its built-in keymap. Changes cannot be saved. Your saved settings were not deleted. ${RESTART}`,
    ],
    [
      StorageState.STORAGE_MARKER_UNREADABLE,
      `The keyboard's settings storage cannot be used (its factory reset marker could not be read or written). The saved settings could not be read, so the keyboard uses its built-in keymap. Changes cannot be saved. ${RESTART}`,
    ],
    [
      99 as StorageState,
      `The keyboard's settings storage cannot be used (the reason is unknown). The saved settings could not be read, so the keyboard uses its built-in keymap. Changes cannot be saved. Your saved settings were not deleted. ${RESTART}`,
    ],
  ])("explains state %s and cannot be dismissed", (storageState, text) => {
    expect(show({ storageState })).toBe(text);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("does not claim the built-in keymap while unsaved changes are in use", () => {
    expect(
      show({ storageState: StorageState.STORAGE_CORRUPT, unsaved: true })
    ).toBe(
      `The keyboard's settings storage cannot be used (it is damaged). The keyboard keeps its current settings until it restarts. Changes cannot be saved. Your saved settings were not deleted. ${RESTART}`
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
