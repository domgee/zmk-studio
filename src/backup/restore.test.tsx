// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ErrorConditions,
  MetaError,
  RpcTimeoutError,
} from "@zmkfirmware/zmk-studio-ts-client";
import {
  Half,
  RestoreStatus,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  defaultLedOptions,
  DUAL_FUNCTION_BEHAVIORS,
  FakeKeyboard,
  infoWithBackup,
  infoWithLed,
  LED_KEY_COUNT,
  PLAIN,
  UNLOCK,
} from "../test/fakeKeyboard";

const mocks = vi.hoisted(() => ({
  create_rpc_connection: vi.fn(),
  call_rpc: vi.fn(),
  connect: vi.fn(),
  invoke: vi.fn(),
  destroy: vi.fn(async () => {}),
  events: {} as Record<string, (event: any) => void>,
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
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (name: string, cb: () => void) => {
    mocks.events[name] = cb;
    return () => {};
  },
}));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    destroy: mocks.destroy,
    onCloseRequested: async (cb: () => void) => {
      mocks.events["close"] = cb;
      return () => {};
    },
  }),
}));

import App from "../App";
import { buildBackup } from "./format";
import { readBackup } from "./readBackup";

const COMMIT_TIMEOUT_MS = 30_000;
// What the backup holds for the first key in the tests that edit it. Saved is PLAIN, and the edit is UNLOCK
const BACKED_UP = 5;
const NOTHING_CHANGED = /Nothing was changed\./;

type Request = Parameters<FakeKeyboard["call"]>[1];

let keyboard: FakeKeyboard;
let transportAbort: AbortController;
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

// Get what the keymap shows on the first key
const shownFirstKey = () =>
  screen.getAllByText(/^(Plain|Unlock|Backed up)$/)[0].textContent;

// Try every way out. None of them may do anything while a backup or a restore runs
const tryToLeave = async () => {
  await step(() => mocks.events["quit-requested"]({}));
  await step(() => mocks.events["close"]({ preventDefault: vi.fn() }));
  for (const item of ["Disconnect", "Restart Side half to bootloader"]) {
    await choose(item);
  }
};

const expectNothingLeft = () => {
  expect(mocks.destroy).not.toHaveBeenCalled();
  expect(transportAbort.signal.aborted).toBe(false);
  expect(isShown("Unsaved changes")).toBe(false);
  expect(isShown("It is on USB, restart")).toBe(false);
};

// Name every request by its service and its call
const allRequests = () =>
  keyboard.requests.flatMap((r) =>
    Object.entries(r).flatMap(([service, call]) =>
      Object.keys(call as object).map((name) => `${service}.${name}`)
    )
  );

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
  keyboard.info.halves = [
    Half.fromPartial({
      id: 0,
      name: "Main",
      connected: true,
      canRestart: true,
    }),
    Half.fromPartial({
      id: 1,
      name: "Side",
      connected: true,
      canRestart: true,
    }),
  ];
  keyboard.behaviors.push({
    id: BACKED_UP,
    displayName: "Backed up",
    metadata: [],
  });
  // Keep a second unlock key, so no warning opens
  keyboard.stored[0].bindings[1].behaviorId = UNLOCK;

  files = { firmware_info: () => [] };
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (command, args) => {
    const command_answer = files[command];
    if (!command_answer) {
      throw new Error(`Unexpected command ${command}`);
    }

    return command_answer(args);
  });
  mocks.destroy.mockClear();
  transportAbort = new AbortController();
  mocks.connect.mockResolvedValue({ abortController: transportAbort });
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

  it("holds off every way out, so no Discard gets into it", async () => {
    files.backup_save_as = () => "/x";
    await openApp();
    await editFirstKey();
    const answerRead = keyboard.delay((r) => !!r.settings?.backupRead);
    keyboard.requests.length = 0;

    await backUp();
    // Forget what opening the menu asked for
    const before = keyboard.requests.length;
    await tryToLeave();
    expect(keyboard.requests).toHaveLength(before);
    expect(isShown("Wait until the backup is done.")).toBe(true);
    expectNothingLeft();
    await step(answerRead);

    expect(isShown(/Backup saved to \/x/)).toBe(true);
    expect(isShown("Wait until the backup is done.")).toBe(false);
    expect(allRequests()).not.toContain("keymap.discardChanges");
    expect(allRequests()).not.toContain("settings.restart");

    await step(() => mocks.events["quit-requested"]({}));
    expect(isShown("Unsaved changes")).toBe(true);
  });

  it("lets the user quit when the connection is lost meanwhile", async () => {
    await openApp();
    keyboard.delay((r) => !!r.settings?.backupRead);
    await backUp();

    await step(() => keyboard.notifications.close());
    await step(() => mocks.events["quit-requested"]({}));

    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("holds off a quit while an edit before it is not answered", async () => {
    files.backup_save_as = () => "/x";
    await openApp();
    const answerEdit = keyboard.delay((r) => !!r.keymap?.setLayerBinding);
    await editFirstKey();
    await backUp();

    await step(() => mocks.events["quit-requested"]({}));
    await step(answerEdit);

    expect(isShown(/Backup saved to \/x/)).toBe(true);
    expectNothingLeft();
  });

  it("lets the user quit while the file panel is open, and drops what comes after", async () => {
    let fail!: (e: unknown) => void;
    files.backup_save_as = () => new Promise((_, reject) => (fail = reject));
    await openApp();
    await backUp();

    await step(() => mocks.events["quit-requested"]({}));
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
    expect(isShown("Wait until the backup is done.")).toBe(false);

    await step(() => fail({ code: "io", text: "The disk is full" }));
    expect(isShown(/could not be saved/)).toBe(false);
  });

  it("still tells where it is when the connection is lost at the file panel", async () => {
    let save!: (path: string) => void;
    files.backup_save_as = () => new Promise((resolve) => (save = resolve));
    await openApp();
    await backUp();

    await step(() => keyboard.notifications.close());
    await step(() => save("/x"));

    expect(isShown("Backup saved to /x.")).toBe(true);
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

  describe("on a keyboard with LED colours", () => {
    const painted = Array.from({ length: LED_KEY_COUNT }, (_, i) => i);
    const options = { ...defaultLedOptions(), timeoutS: 90 };

    beforeEach(() => {
      const { halves } = keyboard.info!;
      keyboard = new FakeKeyboard(LED_KEY_COUNT);
      keyboard.info = { ...infoWithLed(), halves };
      keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
      keyboard.stored[0].bindings[1].behaviorId = UNLOCK;
      mocks.create_rpc_connection.mockReturnValue(keyboard.conn);
      mocks.call_rpc.mockImplementation(keyboard.call);
    });

    it("brings back the colours, the palette and the options", async () => {
      keyboard.ledColors.set(1, painted);
      keyboard.ledPalette[0] = 200;
      keyboard.ledOptions = options;
      openFile(await makeFile());

      keyboard.ledColors.clear();
      keyboard.ledPalette[0] = 100;
      keyboard.ledOptions = defaultLedOptions();
      await openApp();
      await choose("Restore from backup…");
      expect(dialog().textContent).not.toContain("no LED settings");
      await answer("Restore");

      expect(keyboard.ledColors.get(1)).toEqual(painted);
      expect(keyboard.ledPalette[0]).toBe(200);
      expect(keyboard.ledOptions).toEqual(options);
    });

    it.each([
      ["fewer", 10, [...painted.slice(0, 10), 255, 255]],
      ["more", 14, painted],
    ])(
      "brings back the colours of a keyboard with %s keys",
      async (_, count, expected) => {
        const target = keyboard;
        keyboard = new FakeKeyboard(count);
        keyboard.info = target.info;
        keyboard.ledColors.set(
          1,
          Array.from({ length: count }, (_, i) => i)
        );
        mocks.call_rpc.mockImplementation(keyboard.call);
        openFile(await makeFile());

        keyboard = target;
        mocks.call_rpc.mockImplementation(keyboard.call);
        await openApp();
        await restore();

        expect(keyboard.ledColors.get(1)).toEqual(expected);
      }
    );

    it("tells that an older backup resets them", async () => {
      const { info } = keyboard;
      keyboard.info = { ...infoWithBackup(), halves: info!.halves };
      openFile(await makeFile());
      keyboard.info = info;
      keyboard.ledColors.set(1, painted);
      await openApp();

      await choose("Restore from backup…");
      expect(dialog().textContent).toContain(
        "This backup has no LED settings."
      );
      await answer("Restore");

      expect(keyboard.ledColors.size).toBe(0);
    });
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
      "Backup of Keyboard from 2026-12-26 13:05: 2 layers, 0 combos. It replaces all layers, layer names, combos and dual-function options on the keyboard and is saved at once. This cannot be undone.",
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

  it.each(["restoreWrite", "restoreCommit"] as const)(
    "holds off every way out while it waits for %s",
    async (request) => {
      openFile(await makeFile());
      await openApp();
      await editFirstKey();
      await choose("Restore from backup…");
      const answerRequest = keyboard.delay((r) => !!r.settings?.[request]);
      keyboard.requests.length = 0;

      await answer("Restore");
      await tryToLeave();
      expect(
        within(dialog()).getByText("Wait until the restore is done.")
      ).toBeTruthy();
      expectNothingLeft();
      await step(answerRequest);

      const requests = allRequests();
      const end = requests.indexOf("settings.restoreCommit");
      expect(end).toBeGreaterThan(4);
      expect(requests.slice(0, end)).toEqual([
        "settings.restoreBegin",
        ...Array(end - 1).fill("settings.restoreWrite"),
      ]);
      expect(requests).not.toContain("settings.restart");
      expect(isShown("The backup is restored and saved.")).toBe(true);
      expect(isShown("Wait until the restore is done.")).toBe(false);
      expectNothingLeft();
    }
  );

  it("is cancelled by a quit while the question is open", async () => {
    openFile(await makeFile());
    await openApp();
    await editFirstKey();
    await choose("Restore from backup…");

    await step(() => mocks.events["quit-requested"]({}));

    expect(dialogIsOpen()).toBe(false);
    expect(isShown("Unsaved changes")).toBe(true);
    await step(() =>
      fireEvent.click(
        within(
          screen.getByText("Unsaved changes").closest("dialog")!
        ).getByText("Discard")
      )
    );
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
    expect(requestNames()).toEqual([]);
  });

  describe("with an open file panel", () => {
    let choosing: Promise<{ fileName: string; text: string } | null>;
    let pick: (text: string) => void;

    beforeEach(() => {
      choosing = new Promise((resolve) => {
        pick = (text) => resolve({ fileName: "x", text });
      });
      files.backup_open = () => choosing;
    });

    it("lets the user quit, and drops what comes after", async () => {
      await openApp();
      await choose("Restore from backup…");

      await step(() => mocks.events["quit-requested"]({}));
      expect(mocks.destroy).toHaveBeenCalledTimes(1);
      expect(isShown("Wait until the restore is done.")).toBe(false);

      await step(() => pick("something else"));
      expect(isShown("This file is not a ZMK Studio backup.")).toBe(false);
      expect(dialogIsOpen()).toBe(false);
    });

    it("does not ask while the question about unsaved changes is open", async () => {
      const file = await makeFile();
      await openApp();
      await editFirstKey();
      await choose("Restore from backup…");
      await step(() => mocks.events["quit-requested"]({}));
      expect(isShown("Unsaved changes")).toBe(true);

      await step(() => pick(file));

      expect(dialogIsOpen()).toBe(false);
      expect(isShown("Unsaved changes")).toBe(true);
      expect(requestNames()).toEqual([]);
    });

    it("goes on when the user stays after all", async () => {
      const file = await makeFile();
      await openApp();
      await editFirstKey();
      await choose("Restore from backup…");
      await step(() => mocks.events["quit-requested"]({}));
      await step(() =>
        fireEvent.click(
          within(
            screen.getByText("Unsaved changes").closest("dialog")!
          ).getByText("Cancel")
        )
      );

      await step(() => pick(file));

      expect(dialogIsOpen()).toBe(true);
    });
  });

  it("takes the last result away when the next one is confirmed", async () => {
    const OK = "The backup is restored and saved.";
    const NO_SPACE = /There is not enough room on the keyboard/;
    openFile(await makeFile());
    await openApp();

    await restore();
    expect(isShown(OK)).toBe(true);

    keyboard.restoreStatus.commit = RestoreStatus.RESTORE_ERR_NO_SPACE;
    const file = files.backup_open;
    files.backup_open = () => null;
    await choose("Restore from backup…");
    expect(isShown(OK)).toBe(true);

    files.backup_open = file;
    await choose("Restore from backup…");
    await answer("Cancel");
    expect(isShown(OK)).toBe(true);

    await restore();
    expect(isShown(OK)).toBe(false);
    expect(isShown(NO_SPACE)).toBe(true);

    openFile("something else");
    await choose("Restore from backup…");
    expect(isShown(NO_SPACE)).toBe(true);
    expect(isShown("This file is not a ZMK Studio backup.")).toBe(true);

    files.backup_open = file;
    keyboard.restoreStatus.commit = undefined;
    await restore();
    expect(isShown(NO_SPACE)).toBe(false);
    expect(isShown("This file is not a ZMK Studio backup.")).toBe(false);
    expect(isShown(OK)).toBe(true);
  });

  // Edit the first key, then restore a backup that holds something else for it
  const editAndRestore = async (prepare: () => void) => {
    const [first] = keyboard.stored[0].bindings;
    first.behaviorId = BACKED_UP;
    openFile(await makeFile());
    first.behaviorId = PLAIN;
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
        "The keyboard refused the backup (the keymap, slot 3). Nothing was changed.",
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
      expect(shownFirstKey()).toBe("Unlock");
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
    it.each<[RestoreStatus, string, string, boolean]>([
      [
        RestoreStatus.RESTORE_ERR_NO_SPACE,
        "There is not enough room on the keyboard for the backup. It uses its saved settings again.",
        "Plain",
        false,
      ],
      [
        RestoreStatus.RESTORE_ERR_SAVE_FAILED,
        "The keyboard could not save the backup. It uses its saved settings again.",
        "Plain",
        false,
      ],
      [
        RestoreStatus.RESTORE_ERR_NOT_SAVED,
        "The backup is in use on the keyboard but is not saved. Choose Save to try again, or Discard to go back to the saved settings.",
        "Backed up",
        true,
      ],
      [
        RestoreStatus.RESTORE_ERR_SAVE_UNKNOWN,
        "The backup is in use on the keyboard, but it is not known whether it was saved. Do not choose Discard. Switch the keyboard off and on, connect again and check the settings.",
        "Backed up",
        true,
      ],
      // The edit made before it is still there
      [
        RestoreStatus.RESTORE_ERR_BUSY,
        "The keyboard was busy with pressed keys. Nothing was changed. Release all keys and try again.",
        "Unlock",
        true,
      ],
    ])("with status %s", async (status, text, firstKey, unsaved) => {
      await editAndRestore(() => (keyboard.restoreStatus.commit = status));

      expect(isShown(text)).toBe(true);
      expect(dialogIsOpen()).toBe(false);
      expect(keymapReads()).toBe(1);
      expect(headerButton("Undo").disabled).toBe(true);
      expect(headerButton("Save").disabled).toBe(!unsaved);
      expect(shownFirstKey()).toBe(firstKey);
    });

    it.each([
      RestoreStatus.RESTORE_ERR_NO_SPACE,
      RestoreStatus.RESTORE_ERR_SAVE_FAILED,
    ])("and tells about unreadable ones, with status %s", async (status) => {
      await editAndRestore(() => {
        keyboard.restoreStatus.commit = status;
        mocks.call_rpc.mockImplementation((conn, req) => {
          if (req.settings?.restoreCommit) {
            keyboard.info!.unreadableRecords = 1;
          }

          return keyboard.call(conn, req);
        });
      });

      expect(
        isShown(
          /It uses its saved settings again\. Some of them could not be read and show their built-in version\.$/
        )
      ).toBe(true);
    });

    it("in the saved order, without a layer added since", async () => {
      keyboard.order = [1, 0];
      openFile(await makeFile());
      keyboard.order = [0, 1];
      await openApp();
      await step(() => fireEvent.click(screen.getByLabelText("Add layer")));
      expect(keyboard.order).toEqual([0, 1, 2]);
      expect(isShown("L2")).toBe(true);
      keyboard.restoreStatus.commit = RestoreStatus.RESTORE_ERR_NO_SPACE;

      await restore();

      const rows = within(
        screen.getByRole("listbox", { name: "Keymap Layer" })
      ).getAllByRole("option");
      expect(rows.map((row) => row.textContent)).toEqual(["L0", "L1"]);
      expect(headerButton("Save").disabled).toBe(true);
    });

    it("and does not claim that the saved ones are safe when that is not known", async () => {
      await editAndRestore(
        () =>
          (keyboard.restoreStatus.commit =
            RestoreStatus.RESTORE_ERR_SAVE_UNKNOWN)
      );

      expect(isShown(/it is not known whether it was saved/)).toBe(true);
      expect(isShown(/storage cannot be used \(it is damaged\)/)).toBe(true);
      expect(isShown(/Your saved settings were not deleted/)).toBe(false);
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

    it("does not claim after a new connection that the saved settings are safe", async () => {
      await editAndRestore(() => failOn(isCommit, new RpcTimeoutError(10)));

      const { info } = keyboard;
      keyboard = new FakeKeyboard();
      keyboard.info = info;
      keyboard.info!.storageState = StorageState.STORAGE_CORRUPT;
      mocks.create_rpc_connection.mockReturnValue(keyboard.conn);
      mocks.call_rpc.mockImplementation(keyboard.call);
      await click("Port");

      expect(isShown(/so changes cannot be saved/)).toBe(true);
      expect(isShown(/Your saved settings were not deleted/)).toBe(false);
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
