import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { UserError } from "../rpc/errors";
import {
  chooseBackupFolder,
  openBackup,
  saveBackupAs,
  saveBackupInFolder,
} from "./backupFiles";

describe("backup files", () => {
  beforeEach(() => {
    invoke.mockReset();
  });

  it("calls the commands of the desktop side", async () => {
    invoke.mockResolvedValue(null);

    await saveBackupInFolder("Name", "content");
    await saveBackupAs("Name", "content");
    await openBackup();
    await chooseBackupFolder();

    expect(invoke.mock.calls).toEqual([
      ["backup_save_auto", { baseName: "Name", content: "content" }],
      ["backup_save_as", { baseName: "Name", content: "content" }],
      ["backup_open", undefined],
      ["backup_folder_choose", undefined],
    ]);
  });

  it.each([
    [
      "permission_denied",
      "macOS blocked access to the backup folder. Allow ZMK Studio under System Settings, Privacy & Security, Files and Folders, or choose another backup folder.",
    ],
    [
      "bootloader_drive",
      "A backup cannot go on a bootloader drive. Choose another folder.",
    ],
    [
      "settings_unreadable",
      "The app's settings file could not be read, so the backup folder is not known. Choose the backup folder again.",
    ],
    ["io", "The backup could not be saved: The disk is full."],
  ])("has a text for %s", async (code, text) => {
    invoke.mockRejectedValue({ code, text: "The disk is full" });

    await expect(saveBackupInFolder("Name", "")).rejects.toThrow(
      new UserError(text)
    );
  });

  it("tells what failed", async () => {
    invoke.mockRejectedValue({ code: "io", text: "No such file." });

    await expect(openBackup()).rejects.toThrow(
      new UserError("The backup could not be opened: No such file.")
    );
    await expect(chooseBackupFolder()).rejects.toThrow(
      new UserError("The backup folder could not be changed: No such file.")
    );
  });
});
