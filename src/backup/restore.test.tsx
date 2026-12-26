// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ErrorConditions,
  MetaError,
  RpcTimeoutError,
} from "@zmkfirmware/zmk-studio-ts-client";
import {
  RestoreStatus,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  FakeKeyboard,
  infoWithBackup,
  PLAIN,
  UNLOCK,
} from "../test/fakeKeyboard";

const mocks = vi.hoisted(() => ({
  create_rpc_connection: vi.fn(),
  call_rpc: vi.fn(),
  connect: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock("@zmkfirmware/zmk-studio-ts-client", async (original) => ({
  ...(await original<object>()),
  create_rpc_connection: mocks.create_rpc_connection,
  call_rpc: mocks.call_rpc,
}));
vi.mock("../tauri/ble", () => ({
  list_devices: async () => [],
  connect: vi.fn(),
}));
vi.mock("../tauri/serial", () => ({
  list_devices: async () => [{ id: "1", label: "Port" }],
  connect: mocks.connect,
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/app", () => ({ getVersion: async () => "1.0.0" }));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ onCloseRequested: async () => () => {} }),
}));

import App from "../App";
import { buildBackup } from "./format";
import { readBackup } from "./readBackup";
import { backUpBeforeUpdate } from "./saveBackup";

const COMMIT_TIMEOUT_MS = 30_000;
const NOTHING_CHANGED = /Nothing was changed\./;

type Request = Parameters<FakeKeyboard["call"]>[1];

let keyboard: FakeKeyboard;
// The answers of the desktop side, by command
let files: Record<string, (args: any) => unknown>;

const flush = () => new Promise((r) => setTimeout(r, 20));

async function step(action: () => unknown) {
  await act(async () => {
    action();
    await flush();
  });
}

const click = (text: string | RegExp) =>
  step(() => fireEvent.click(screen.getAllByText(text)[0]));

const choose = async (item: string) => {
  await click("Keyboard");
  await step(() =>
    fireEvent.click(screen.getByRole("menuitem", { name: item }))
  );
};

const backUp = () => choose("Back up…");

async function openApp() {
  await step(() => render(<App />));
  await click("Port");
  keyboard.requests.length = 0;
}

// Get the content of a backup file of the keyboard as it is now
const makeFile = async () =>
  await buildBackup(
    await readBackup(keyboard.conn, {
      createdAt: new Date(2026, 11, 26, 13, 5),
      reason: "manual",
      appVersion: "1.0.0",
    })
  );

const openFile = (text: string) =>
  (files.backup_open = () => ({ fileName: "x.zmkbackup.json", text }));

const dialog = () =>
  screen.getByText("Restore this backup?").closest("dialog")!;
const dialogIsOpen = () => screen.queryByText("Restore this backup?") !== null;

const answer = (label: "Restore" | "Cancel") =>
  step(() => fireEvent.click(within(dialog()).getByText(label)));

const restore = async () => {
  await choose("Restore from backup…");
  await answer("Restore");
};

// Pick a behavior for the first key, also while the editor is blocked
const editFirstKey = async (behaviorId = UNLOCK) => {
  await click(/^(Plain|Unlock)$/);
  await step(() =>
    fireEvent.change(screen.getByRole("combobox", { name: "Behavior" }), {
      target: { value: String(behaviorId) },
    })
  );
};

const headerButton = (name: string) =>
  screen.getByLabelText(name).closest("button")!;

const isShown = (text: string | RegExp) =>
  screen.queryAllByText(text).length > 0;

const requestNames = () =>
  keyboard.requests.flatMap(({ settings }) =>
    Object.keys(settings ?? {}).filter((k) => /^(restore|backup)/.test(k))
  );
const keymapReads = () =>
  keyboard.requests.filter((r) => r.keymap?.getKeymap).length;

// Answer matching requests with an error
const failOn = (matches: (req: Request) => boolean, error: Error) =>
  mocks.call_rpc.mockImplementation((conn, req) =>
    matches(req) ? Promise.reject(error) : keyboard.call(conn, req)
  );

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "log").mockImplementation(() => {});

  keyboard = new FakeKeyboard();
  keyboard.info = infoWithBackup();
  // Keep a second unlock key, so no warning opens
  keyboard.stored[0].bindings[1].behaviorId = UNLOCK;

  files = {};
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (command, args) => {
    const command_answer = files[command];
    if (!command_answer) {
      throw new Error(`Unexpected command ${command}`);
    }

    return command_answer(args);
  });
  mocks.connect.mockResolvedValue({ abortController: new AbortController() });
  mocks.create_rpc_connection.mockReturnValue(keyboard.conn);
  mocks.call_rpc.mockReset();
  mocks.call_rpc.mockImplementation(keyboard.call);
});

describe("a backup", () => {
  it("is saved where the user chooses, with the unsaved changes", async () => {
    const saved: any[] = [];
    files.backup_save_as = (args) => {
      saved.push(args);
      return "/backups/x.zmkbackup.json";
    };
    await openApp();
    await editFirstKey();

    await backUp();

    expect(
      isShown(
        "Backup saved to /backups/x.zmkbackup.json. It includes your unsaved changes."
      )
    ).toBe(true);
    expect(saved).toHaveLength(1);
    expect(saved[0].baseName).toMatch(
      /^Keyboard \d{4}-\d\d-\d\d \d\d\.\d\d\.\d\d$/
    );
    expect(JSON.parse(saved[0].content)).toMatchObject({
      reason: "manual",
      complete: true,
      unsaved_changes: true,
      app: { version: "1.0.0" },
    });
  });

  it("says nothing when the user cancels", async () => {
    files.backup_save_as = () => null;
    await openApp();

    await backUp();

    expect(isShown(/Backup saved/)).toBe(false);
  });

  it("tells that it is incomplete", async () => {
    keyboard.info!.unreadableRecords = 1;
    files.backup_save_as = () => "/x";
    await openApp();

    await backUp();

    expect(
      isShown(
        "Backup saved to /x. It is incomplete, because the keyboard could not read some of its saved settings."
      )
    ).toBe(true);
  });

  it("tells why it could not be saved", async () => {
    files.backup_save_as = () => {
      throw { code: "bootloader_drive", text: "" };
    };
    await openApp();

    await backUp();

    expect(
      isShown(
        "A backup cannot go on a bootloader drive. Choose another folder."
      )
    ).toBe(true);
  });

  it("finishes the edit before it and refuses edits meanwhile", async () => {
    files.backup_save_as = () => "/x";
    await openApp();
    const answerEdit = keyboard.delay((r) => !!r.keymap?.setLayerBinding);
    const answerRead = keyboard.delay((r) => !!r.settings?.backupRead);
    await editFirstKey();

    await backUp();
    expect(requestNames()).toEqual([]);
    await step(answerEdit);
    await editFirstKey(PLAIN);
    await step(answerRead);

    expect(keyboard.edits()).toHaveLength(1);
    expect(isShown(/It includes your unsaved changes/)).toBe(true);

    await editFirstKey(PLAIN);
    expect(keyboard.edits()).toHaveLength(2);
  });

  it("goes to the backup folder without a dialog before an update", async () => {
    const saved: any[] = [];
    files.backup_save_auto = (args) => {
      saved.push(args);
      return "/backups/auto";
    };

    const result = await backUpBeforeUpdate(keyboard.conn);

    expect(result).toEqual({
      path: "/backups/auto",
      complete: true,
      unsavedChanges: false,
    });
    expect(saved[0].baseName).toMatch(/ before update$/);
    expect(JSON.parse(saved[0].content).reason).toBe("before-update");
  });

  it("counts as failed before an update when the folder is not known", async () => {
    files.backup_save_auto = () => {
      throw { code: "settings_unreadable", text: "settings.json" };
    };

    await expect(backUpBeforeUpdate(keyboard.conn)).rejects.toThrow(
      /the backup folder is not known/
    );
  });
});

it("tells which backup folder was chosen", async () => {
  files.backup_folder_choose = () => "/other";
  await openApp();

  await choose("Backup folder…");

  expect(isShown("Backups are kept in /other.")).toBe(true);
});

describe("a restore", () => {
  it("brings back what the backup holds", async () => {
    keyboard.order = [1, 0];
    keyboard.combos.set(2, {
      keyPositions: [0, 1],
      binding: { behaviorId: PLAIN, param1: 0, param2: 0 },
      layerMask: 1,
      windowMs: 50,
      idleMs: 0,
      releaseOnLastKey: false,
      enabled: true,
    });
    const before = structuredClone({
      stored: keyboard.stored,
      combos: keyboard.combos,
    });
    openFile(await makeFile());

    keyboard.order = [0, 1, 2];
    keyboard.combos.clear();
    keyboard.stored[1].name = "Renamed";
    await openApp();
    await editFirstKey();

    await restore();

    expect(keyboard.order).toEqual([1, 0]);
    expect(keyboard.combos).toEqual(before.combos);
    expect(keyboard.stored).toEqual(before.stored);
    expect(isShown("The backup is restored and saved.")).toBe(true);
    expect(dialogIsOpen()).toBe(false);
    expect(headerButton("Save").disabled).toBe(true);
    expect(headerButton("Undo").disabled).toBe(true);
    expect(isShown("Renamed")).toBe(false);
  });

  it("sends the records in parts, then the order", async () => {
    openFile(await makeFile());
    await openApp();

    await restore();

    const names = requestNames();
    expect(names[0]).toBe("restoreBegin");
    expect(names[names.length - 1]).toBe("restoreCommit");
    const writes = keyboard.requests.flatMap(
      ({ settings }) => settings?.restoreWrite ?? []
    );
    expect(names).toHaveLength(writes.length + 2);
    expect(writes.length).toBeGreaterThan(4);
    expect(writes.every((w) => w.data.length <= 40)).toBe(true);

    const commit = mocks.call_rpc.mock.calls.find(
      ([, req]) => req.settings?.restoreCommit
    )!;
    expect(Array.from(commit[1].settings.restoreCommit.layerOrder)).toEqual([
      0,
      1,
      ...Array(30).fill(0xff),
    ]);
    expect(commit[2]).toEqual({ timeoutMs: COMMIT_TIMEOUT_MS });
  });

  it("asks first, with what applies", async () => {
    openFile(await makeFile());
    keyboard.serial = Uint8Array.of(1);
    await openApp();
    await editFirstKey();

    await choose("Restore from backup…");

    const texts = [...dialog().querySelectorAll("p")].map((p) => p.textContent);
    expect(texts).toEqual([
      "Backup of Keyboard from 2026-12-26 13:05: 2 layers, 0 combos. It replaces all layers, layer names and combos on the keyboard and is saved at once. This cannot be undone.",
      "Your unsaved changes are lost, also when the keyboard cannot save the backup.",
      "The backup comes from another keyboard of this model (Keyboard, serial ending c3d4).",
    ]);

    await answer("Cancel");
    expect(dialogIsOpen()).toBe(false);
    expect(requestNames()).toEqual([]);
    expect(headerButton("Undo").disabled).toBe(false);
  });

  it("refuses a file before it sends anything", async () => {
    openFile("something else");
    await openApp();

    await choose("Restore from backup…");

    expect(isShown("This file is not a ZMK Studio backup.")).toBe(true);
    expect(dialogIsOpen()).toBe(false);
    expect(requestNames()).toEqual([]);
  });

  it("closes the question when the connection is lost", async () => {
    openFile(await makeFile());
    await openApp();
    await choose("Restore from backup…");

    await step(() => keyboard.notifications.close());

    expect(dialogIsOpen()).toBe(false);
    expect(requestNames()).toEqual([]);
  });

  it("refuses edits from the question to the end, and shows its progress", async () => {
    openFile(await makeFile());
    await openApp();
    const answerWrite = keyboard.delay((r) => !!r.settings?.restoreWrite);

    await choose("Restore from backup…");
    await editFirstKey();
    await answer("Restore");
    await editFirstKey();
    expect(within(dialog()).getByRole("status").textContent).toBe(
      "Restoring… 0 %"
    );
    expect(
      within(dialog()).getByText<HTMLButtonElement>("Cancel").disabled
    ).toBe(true);
    await step(answerWrite);

    expect(keyboard.edits()).toEqual([]);
    await editFirstKey();
    expect(keyboard.edits()).toHaveLength(1);
  });

  // Edit the first key, then restore a backup made before that edit
  const editAndRestore = async (prepare: () => void) => {
    openFile(await makeFile());
    await openApp();
    await editFirstKey();
    prepare();
    keyboard.requests.length = 0;
    await restore();
  };

  describe("that is refused changes nothing", () => {
    it.each<[string, () => void, string]>([
      [
        "for a wrong record",
        () =>
          (keyboard.restoreStatus.commit =
            RestoreStatus.RESTORE_ERR_INVALID_RECORD),
        "The keyboard refused the backup (feature 1, slot 3). Nothing was changed.",
      ],
      [
        "for a wrong order",
        () =>
          (keyboard.restoreStatus.commit =
            RestoreStatus.RESTORE_ERR_INVALID_ORDER),
        "The keyboard refused the backup. Nothing was changed. Try again.",
      ],
      [
        "for a wrong slot",
        () =>
          (keyboard.restoreStatus.write =
            RestoreStatus.RESTORE_ERR_INVALID_SLOT),
        "The keyboard refused the backup. Nothing was changed. Try again.",
      ],
      [
        "because something else ended it",
        () =>
          (keyboard.restoreStatus.commit =
            RestoreStatus.RESTORE_ERR_NO_SESSION),
        "The keyboard refused the backup. Nothing was changed. Try again.",
      ],
      [
        "without an unlock key",
        () =>
          (keyboard.restoreStatus.commit =
            RestoreStatus.RESTORE_ERR_NO_UNLOCK_KEY),
        "The backup has no Studio unlock key that a key press can reach, so the keyboard could not be unlocked afterwards. Nothing was changed.",
      ],
      [
        "by an error before the commit",
        () =>
          failOn(
            (r) => !!r.settings?.restoreWrite,
            new MetaError(ErrorConditions.GENERIC)
          ),
        "The restore stopped: The keyboard could not carry out the request. Nothing was changed.",
      ],
      [
        "by a lock before the commit",
        () =>
          failOn(
            (r) => !!r.settings?.restoreCommit,
            new MetaError(ErrorConditions.UNLOCK_REQUIRED)
          ),
        "The restore stopped: The keyboard is locked. Press its Studio unlock key. Nothing was changed.",
      ],
    ])("%s", async (_name, prepare, text) => {
      await editAndRestore(prepare);

      expect(isShown(text)).toBe(true);
      expect(keyboard.stored[0].bindings[0].behaviorId).toBe(UNLOCK);
      expect(keymapReads()).toBe(0);
      expect(headerButton("Undo").disabled).toBe(false);
      expect(headerButton("Save").disabled).toBe(false);
    });

    it("with the reason when the storage broke meanwhile", async () => {
      await editAndRestore(() => {
        keyboard.restoreStatus.begin = RestoreStatus.RESTORE_ERR_STORAGE;
        mocks.call_rpc.mockImplementation((conn, req) => {
          if (req.settings?.restoreBegin) {
            keyboard.info!.storageState = StorageState.STORAGE_CORRUPT;
          }

          return keyboard.call(conn, req);
        });
      });

      expect(isShown(/\(it is damaged\), so a restore is not possible\./)).toBe(
        true
      );
      expect(isShown(/so changes cannot be saved/)).toBe(true);
      expect(keymapReads()).toBe(0);
    });

    it("by a lost connection before the commit", async () => {
      await editAndRestore(() =>
        failOn((r) => !!r.settings?.restoreWrite, new RpcTimeoutError(10))
      );

      expect(
        isShown(
          "The restore stopped: The keyboard did not answer. The connection was closed. Nothing was changed."
        )
      ).toBe(true);
    });
  });

  describe("that got as far as loading settings reads them again", () => {
    it.each<[RestoreStatus, string, boolean]>([
      [
        RestoreStatus.RESTORE_ERR_NO_SPACE,
        "There is not enough room on the keyboard for the backup. It uses its saved settings again.",
        false,
      ],
      [
        RestoreStatus.RESTORE_ERR_SAVE_FAILED,
        "The keyboard could not save the backup. It uses its saved settings again.",
        false,
      ],
      [
        RestoreStatus.RESTORE_ERR_NOT_SAVED,
        "The backup is in use on the keyboard but is not saved. Choose Save to try again, or Discard to go back to the saved settings.",
        true,
      ],
      [
        RestoreStatus.RESTORE_ERR_SAVE_UNKNOWN,
        "The backup is in use on the keyboard, but it is not known whether it was saved. Do not choose Discard. Switch the keyboard off and on, connect again and check the settings.",
        true,
      ],
      // The edit made before it is still there
      [
        RestoreStatus.RESTORE_ERR_BUSY,
        "The keyboard was busy with pressed keys. Nothing was changed. Release all keys and try again.",
        true,
      ],
    ])("with status %s", async (status, text, unsaved) => {
      await editAndRestore(() => (keyboard.restoreStatus.commit = status));

      expect(isShown(text)).toBe(true);
      expect(dialogIsOpen()).toBe(false);
      expect(keymapReads()).toBe(1);
      expect(headerButton("Undo").disabled).toBe(true);
      expect(headerButton("Save").disabled).toBe(!unsaved);
    });
  });

  describe("whose commit gives no result", () => {
    const UNKNOWN =
      "It is not known whether the backup was restored. Check the keyboard, and restore again if needed.";
    const isCommit = (r: Request) => !!r.settings?.restoreCommit;

    it("reads everything again after an error", async () => {
      await editAndRestore(() =>
        failOn(isCommit, new MetaError(ErrorConditions.GENERIC))
      );

      expect(isShown(UNKNOWN)).toBe(true);
      expect(isShown(NOTHING_CHANGED)).toBe(false);
      expect(keymapReads()).toBe(1);
      expect(headerButton("Undo").disabled).toBe(true);
    });

    it("does not claim anything for a status it does not know", async () => {
      await editAndRestore(
        () => (keyboard.restoreStatus.commit = 99 as RestoreStatus)
      );

      expect(isShown(UNKNOWN)).toBe(true);
      expect(headerButton("Undo").disabled).toBe(true);
    });

    it("tells so after a timeout, which closes the connection", async () => {
      await editAndRestore(() => failOn(isCommit, new RpcTimeoutError(10)));

      expect(isShown(UNKNOWN)).toBe(true);
      expect(
        isShown("The keyboard did not answer. The connection was closed.")
      ).toBe(true);
      expect(headerButton("Undo").disabled).toBe(true);
      expect(dialogIsOpen()).toBe(false);
    });

    it("tells so after a lost connection", async () => {
      await editAndRestore(() => {
        mocks.call_rpc.mockImplementation((conn, req) => {
          if (!isCommit(req)) {
            return keyboard.call(conn, req);
          }

          keyboard.notifications.close();
          return new Promise((_, reject) =>
            setTimeout(() => reject("No response"))
          );
        });
      });

      expect(isShown(UNKNOWN)).toBe(true);
      expect(headerButton("Undo").disabled).toBe(true);
      expect(dialogIsOpen()).toBe(false);
    });
  });
});
