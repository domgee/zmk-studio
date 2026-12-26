// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ErrorConditions, MetaError } from "@zmkfirmware/zmk-studio-ts-client";
import {
  Half,
  type Info,
  UsbState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  FakeKeyboard,
  infoWithBackup,
  UNLOCK,
} from "../test/fakeKeyboard";
import { TARGET, testBoard } from "../test/testBoard";
import type { DriveScan, FirmwareChoice, FirmwareIdentity } from "./firmwareTypes";

const mocks = vi.hoisted(() => ({
  create_rpc_connection: vi.fn(),
  call_rpc: vi.fn(),
  connect: vi.fn(),
  listPorts: vi.fn(),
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
  list_devices: mocks.listPorts,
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

const LOST = /Unsaved changes stay active on the keyboard/;
const COPY_RUNS = "The firmware copy is running. Wait until it is done.";
const OLD: FirmwareIdentity = {
  ...TARGET,
  buildId: "old",
  builtAt: TARGET.builtAt - 1,
};

let keyboard: FakeKeyboard;
let transportAborts: AbortController[];
// The drives by half, and what the desktop side answers
let drives: Record<number, DriveScan["status"]>;
let commands: Record<string, (args: any) => unknown>;

// Let real work such as checksums finish between slices of the fake time
async function pass(ms: number) {
  for (let left = ms; left >= 0; left -= 250) {
    for (let i = 0; i < 5; i++) {
      await new Promise((r) => setImmediate(r));
    }
    await vi.advanceTimersByTimeAsync(Math.min(250, Math.max(left, 0)));
  }
}

const step = (action: () => unknown, ms = 50) =>
  act(async () => {
    action();
    await pass(ms);
  });
const later = (ms: number) => step(() => {}, ms);

const click = (text: string | RegExp) =>
  step(() => fireEvent.click(screen.getAllByText(text)[0]));

const isShown = (text: string | RegExp) =>
  screen.queryAllByText(text).length > 0;

const dialogOf = (title: string) =>
  screen.queryByText(title)?.closest("dialog") ?? null;
const updateDialog = () => dialogOf("Firmware update")!;
const clickIn = (dialog: HTMLElement, label: string) =>
  step(() => fireEvent.click(within(dialog).getByText(label)));
const button = (label: string) =>
  within(updateDialog()).getByText<HTMLButtonElement>(label);
const connectDialogIsOpen = () =>
  screen.getByText("Welcome to ZMK Studio").closest("dialog")!.open;

const sent = (command: string) =>
  mocks.invoke.mock.calls.filter(([name]) => name === command);
const writes = () => sent("firmware_write").map(([, args]) => args);
const infoReads = () =>
  keyboard.requests.filter((r) => r.settings?.getInfo).length;

// Make a keyboard whose halves go to their bootloader when they are told to
function newKeyboard(firmware: FirmwareIdentity | undefined): FakeKeyboard {
  const made = new FakeKeyboard();
  made.info = infoWithBackup();
  made.info.firmware = firmware;
  made.info.halves = ["main", "side"].map((name, id) =>
    Half.fromPartial({
      id,
      name,
      connected: true,
      canRestart: true,
      usb: id === 0 ? UsbState.USB_HOST : UsbState.USB_UNKNOWN,
    })
  );
  // Keep a second unlock key, so no warning opens
  made.stored[0].bindings[1].behaviorId = UNLOCK;
  made.onRestart = (half) => {
    drives[half] = "one";
    made.info!.halves[half].connected = false;
  };
  return made;
}

// Take the file as the bootloader does, so the half starts with the new firmware
function finishCopy(half: number) {
  delete drives[half];

  if (half === 0) {
    keyboard = newKeyboard(TARGET);
  } else {
    const { halves } = keyboard.info!;
    setTimeout(() => (halves[half].connected = true), 3000);
  }
}

const scanAnswer = () =>
  testBoard().halves.map(({ id }) => ({
    board: "testboard",
    half: id,
    status: drives[id] ?? "none",
    driveId: drives[id] === "one" ? `drive ${id}` : null,
  }));

const editFirstKey = async () => {
  await click(/^(Plain|Unlock)$/);
  await step(() =>
    fireEvent.change(screen.getByRole("combobox", { name: "Behavior" }), {
      target: { value: String(UNLOCK) },
    })
  );
};

async function openApp() {
  await step(() => render(<App />));
  await click("Port");
}

async function chooseItem(name: string) {
  await click("Keyboard");
  await step(() => fireEvent.click(screen.getByRole("menuitem", { name })));
}

const openUpdate = () => chooseItem("Firmware update…");

const startUpdate = async () => {
  await openApp();
  await openUpdate();
  await clickIn(updateDialog(), "Update");
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  for (const method of ["error", "log", "warn"] as const) {
    vi.spyOn(console, method).mockImplementation(() => {});
  }

  keyboard = newKeyboard(OLD);
  drives = {};
  transportAborts = [];

  commands = {
    firmware_info: () => [testBoard()],
    firmware_clear_chosen: () => null,
    firmware_scan_drives: scanAnswer,
    firmware_write: ({ half }) => {
      finishCopy(half);
      return { status: "complete", synced: true };
    },
    backup_save_auto: () => "/backups/x.zmkbackup.json",
  };
  mocks.invoke.mockReset();
  mocks.invoke.mockImplementation(async (command, args) => {
    if (!commands[command]) {
      throw new Error(`Unexpected command ${command}`);
    }

    return commands[command](args);
  });

  mocks.destroy.mockClear();
  mocks.listPorts.mockReset();
  mocks.listPorts.mockImplementation(async () => [{ id: "1", label: "Port" }]);
  mocks.connect.mockReset();
  mocks.connect.mockImplementation(async () => {
    const abortController = new AbortController();
    transportAborts.push(abortController);
    return { abortController };
  });
  mocks.create_rpc_connection.mockImplementation(() => keyboard.conn);
  mocks.call_rpc.mockImplementation((conn, req) => keyboard.call(conn, req));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a normal update", () => {
  it("does both halves after one click and checks the version", async () => {
    await openApp();
    await openUpdate();
    await later(5000);
    expect(sent("firmware_scan_drives")).toHaveLength(0);

    await clickIn(updateDialog(), "Update");
    await later(30_000);

    expect(isShown("Update done.")).toBe(true);
    expect(
      isShown("Side half: copied completely, connected again.")
    ).toBe(true);
    expect(isShown(/^Main half: .*, checked\.$/)).toBe(true);
    expect(isShown("Backup saved to /backups/x.zmkbackup.json.")).toBe(true);
    expect(sent("backup_save_auto")[0][1].baseName).toMatch(/before update$/);
    expect(JSON.parse(sent("backup_save_auto")[0][1].content)).toMatchObject({
      reason: "before-update",
      complete: true,
    });
    expect(writes()).toEqual(
      [1, 0].map((half) => ({
        board: "testboard",
        half,
        driveId: `drive ${half}`,
        useChosen: false,
        buildId: TARGET.buildId,
      }))
    );
    expect(isShown(LOST)).toBe(false);
    expect(connectDialogIsOpen()).toBe(false);

    await clickIn(updateDialog(), "Close");
    expect(dialogOf("Firmware update")).toBeNull();
    expect(connectDialogIsOpen()).toBe(false);
    expect(isShown(/older than this app's/)).toBe(false);
    await editFirstKey();
    expect(keyboard.edits()).toHaveLength(1);
  });

  it("asks about unsaved changes before anything else", async () => {
    keyboard.unsaved = true;
    await startUpdate();
    const dialog = dialogOf("Unsaved changes")!;
    expect(
      within(dialog).getAllByRole("button").map((b) => b.textContent)
    ).toEqual(["Save", "Discard", "Cancel"]);

    await clickIn(dialog, "Cancel");
    expect(dialogOf("Firmware update")).toBeNull();
    expect(sent("backup_save_auto")).toHaveLength(0);

    await openUpdate();
    await clickIn(updateDialog(), "Update");
    await clickIn(dialogOf("Unsaved changes")!, "Save");
    await later(30_000);
    expect(isShown("Update done.")).toBe(true);
  });

  it("cannot be left while a half is written", async () => {
    let finish!: () => void;
    commands.firmware_write = ({ half }) =>
      new Promise((resolve) => {
        finish = () => {
          finishCopy(half);
          resolve({ status: "complete", synced: true });
        };
      });
    await startUpdate();
    await later(2000);
    await step(() =>
      mocks.events["firmware_write_progress"]({
        payload: { half: 1, written: 1, total: 2 },
      })
    );
    expect(
      isShown(
        "Copying the firmware to the side half… 50 %. Do not unplug the cable."
      )
    ).toBe(true);

    expect(button("Cancel").disabled).toBe(true);
    await step(() => fireEvent(updateDialog(), new Event("cancel")));
    for (const event of ["quit-requested", "close"]) {
      await step(() => mocks.events[event]({ preventDefault: vi.fn() }));
    }

    expect(within(updateDialog()).getByText(COPY_RUNS)).toBeTruthy();
    expect(mocks.destroy).not.toHaveBeenCalled();

    await step(finish, 3000);
    expect(isShown(COPY_RUNS)).toBe(false);
  });

  it("holds the user back while the backup is read, but not while it is saved", async () => {
    commands.backup_save_auto = () => new Promise(() => {});
    const answer = keyboard.delay((r) => !!r.settings?.backupRead);
    await startUpdate();

    await step(() => mocks.events["quit-requested"]({}));
    expect(isShown("Wait until the backup is done.")).toBe(true);
    expect(mocks.destroy).not.toHaveBeenCalled();

    await step(answer);
    expect(sent("backup_save_auto")).toHaveLength(1);
    expect(isShown("Wait until the backup is done.")).toBe(false);
    await step(() => mocks.events["quit-requested"]({}));
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it.each(["Save", "Discard"])(
    "does not say that nothing changed when the connection is lost after %s",
    async (choice) => {
      keyboard.unsaved = true;
      keyboard.delay((r) => !!r.settings?.backupRead);
      await startUpdate();
      await clickIn(dialogOf("Unsaved changes")!, choice);

      await step(() => keyboard.notifications.close());

      expect(isShown("The connection was lost. No firmware was copied.")).toBe(
        true
      );
      expect(isShown(/Nothing was changed/)).toBe(false);
    }
  );

  it("stops reading the backup on Cancel, so a restore can follow", async () => {
    let content = "";
    commands.backup_save_as = (args) => {
      content = args.content;
      return "/x";
    };
    commands.backup_open = () => ({ fileName: "x", text: content });
    await openApp();
    await chooseItem("Back up…");
    const answer = keyboard.delay((r) => !!r.settings?.backupRead);
    await openUpdate();
    await clickIn(updateDialog(), "Update");

    await clickIn(updateDialog(), "Cancel");
    keyboard.requests.length = 0;
    await step(answer);
    await chooseItem("Restore from backup…");
    await clickIn(dialogOf("Restore this backup?")!, "Restore");

    expect(isShown("The backup is restored and saved.")).toBe(true);
    // The first one was sent before the Cancel
    expect(
      keyboard.requests.filter((r) => r.settings?.backupRead)
    ).toHaveLength(1);
  });

  it("can be left again when no scan answers after the copy", async () => {
    await startUpdate();
    const { firmware_write } = commands;
    commands.firmware_write = (args) => {
      commands.firmware_scan_drives = () => new Promise(() => {});
      return firmware_write(args);
    };
    await later(3000);
    expect(isShown("Finishing…")).toBe(true);
    await step(() => mocks.events["quit-requested"]({}));
    expect(within(updateDialog()).getByText(COPY_RUNS)).toBeTruthy();
    expect(mocks.destroy).not.toHaveBeenCalled();

    await later(10_000);

    expect(
      isShown(/The app could not check whether the side half has restarted/)
    ).toBe(true);
    expect(isShown(COPY_RUNS)).toBe(false);
    await step(() => mocks.events["quit-requested"]({}));
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("says that the end was not checked when the scans fail after the copy", async () => {
    await startUpdate();
    const { firmware_write } = commands;
    commands.firmware_write = (args) => {
      commands.firmware_scan_drives = () => {
        throw new Error("No");
      };
      return firmware_write(args);
    };

    await later(13_000);

    expect(
      isShown(/The app could not check whether the side half has restarted/)
    ).toBe(true);
  });

  it("keeps a copy that hangs as running until it ends", async () => {
    let end!: (result: unknown) => void;
    commands.firmware_write = () => new Promise((r) => (end = r));
    await startUpdate();
    await later(62_000);

    expect(
      isShown(
        "The copy does not go on. If this does not change, unplug the side half. That stops the copy."
      )
    ).toBe(true);
    await step(() => mocks.events["quit-requested"]({}));
    expect(within(updateDialog()).getByText(COPY_RUNS)).toBeTruthy();
    expect(mocks.destroy).not.toHaveBeenCalled();

    await step(() =>
      end({ status: "interrupted", written: 0, total: 3, text: "Gone" })
    );
    expect(isShown(/The copy to the side half stopped at 0 %: Gone/)).toBe(
      true
    );
    await step(() => mocks.events["quit-requested"]({}));
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("stops polling when the app closes", async () => {
    keyboard.onRestart = () => {};
    await startUpdate();
    await later(20_000);

    await step(() => mocks.events["quit-requested"]({}));
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
    const before = [sent("firmware_scan_drives").length, infoReads()];
    await later(30_000);

    expect([sent("firmware_scan_drives").length, infoReads()]).toEqual(before);
  });

  it("keeps the connection of a keyboard that answers with an error, and writes nothing", async () => {
    drives[1] = "one";
    await openApp();
    await openUpdate();
    commands.backup_save_auto = () => {
      mocks.call_rpc.mockImplementation((conn, req) =>
        req.settings?.getInfo
          ? Promise.reject(new MetaError(ErrorConditions.MSG_DECODE_FAILED))
          : keyboard.call(conn, req)
      );
      return "/x";
    };

    await clickIn(updateDialog(), "Update");
    await later(15_000);

    expect(isShown(/Unplug the other keyboard/)).toBe(true);
    expect(writes()).toEqual([]);
    expect(transportAborts.map((a) => a.signal.aborted)).toEqual([false]);
  });

  it("does not write the drive of another keyboard before the restart is answered", async () => {
    const answer = keyboard.delay((r) => !!r.settings?.restart);
    keyboard.onRestart = () => {};
    await startUpdate();
    drives[1] = "one";
    await later(5000);
    expect(writes()).toEqual([]);

    await step(() => keyboard.setLocked(true));
    await step(answer);
    await later(15_000);

    expect(isShown(/Unplug the other keyboard/)).toBe(true);
    expect(writes()).toEqual([]);
  });

  it.each(["list", "connect"])(
    "gives up on the keyboard after 60 s when the %s hangs, and uses nothing that comes later",
    async (hanging) => {
      let finish!: (value: unknown) => void;
      const hang = () => new Promise((r) => (finish = r));
      const { firmware_write } = commands;
      commands.firmware_write = (args) => {
        if (args.half === 0) {
          (hanging === "list"
            ? mocks.listPorts
            : mocks.connect
          ).mockImplementation(hang);
        }

        return firmware_write(args);
      };
      await startUpdate();
      await later(80_000);
      expect(isShown(/The keyboard has not come back/)).toBe(true);
      const attempts = mocks.connect.mock.calls.length;

      const late = { abortController: new AbortController() };
      await step(() =>
        finish(hanging === "list" ? [{ id: "1", label: "Port" }] : late)
      );
      await later(5000);

      expect(mocks.connect).toHaveBeenCalledTimes(attempts);
      expect(late.abortController.signal.aborted).toBe(hanging === "connect");
      expect(keyboard.requests).toEqual([]);
      expect(isShown(/The keyboard has not come back/)).toBe(true);
    }
  );

  it("takes the last result away when the next update copies", async () => {
    await startUpdate();
    commands.firmware_scan_drives = () => {
      throw new Error("No");
    };
    await later(16_000);
    await clickIn(updateDialog(), "Cancel");
    const text =
      "The side half may still be in its bootloader. Switch it off and on again.";
    expect(isShown(text)).toBe(true);

    commands.firmware_scan_drives = scanAnswer;
    await openUpdate();
    await clickIn(updateDialog(), "Cancel");
    expect(isShown(text)).toBe(true);

    // End a run that has not touched a half
    const answer = keyboard.delay((r) => !!r.settings?.backupRead);
    await openUpdate();
    await clickIn(updateDialog(), "Update");
    await clickIn(updateDialog(), "Cancel");
    await step(answer);
    expect(isShown(text)).toBe(true);

    await openUpdate();
    await clickIn(updateDialog(), "Update");
    await later(30_000);

    expect(isShown("Update done.")).toBe(true);
    expect(isShown(text)).toBe(false);
  });

  it("takes the text about a lost connection away when a run ends after a restart", async () => {
    const text = "The connection was lost. No firmware was copied.";
    await openApp();
    await openUpdate();
    await step(() => keyboard.notifications.close());
    expect(isShown(text)).toBe(true);

    keyboard = newKeyboard(OLD);
    keyboard.onRestart = () => {};
    await click("Port");
    await openUpdate();
    await clickIn(updateDialog(), "Update");
    await later(20_000);
    expect(isShown(text)).toBe(true);
    await clickIn(updateDialog(), "Cancel");

    expect(isShown(text)).toBe(false);
    expect(isShown(/may still be in its bootloader/)).toBe(true);
  });

  it("leaves a drive of an earlier run alone until the user has answered everything", async () => {
    drives[1] = "one";
    keyboard.info!.halves[1].connected = false;
    keyboard.unsaved = true;
    commands.backup_save_auto = () => {
      throw { code: "io", text: "Full" };
    };
    await openApp();
    await openUpdate();
    await later(5000);
    expect(writes()).toEqual([]);

    await clickIn(updateDialog(), "Update");
    await later(5000);
    await clickIn(dialogOf("Unsaved changes")!, "Save");
    await later(5000);
    expect(isShown(/Update without a backup\?/)).toBe(true);
    expect(sent("firmware_scan_drives")).toHaveLength(0);
    expect(writes()).toEqual([]);

    await clickIn(updateDialog(), "Update without a backup");
    await later(30_000);
    expect(writes().map(({ half }) => half)).toEqual([1, 0]);
    expect(isShown("Update done.")).toBe(true);
  });

  it("asks when the backup cannot be saved", async () => {
    commands.backup_save_auto = () => {
      throw { code: "settings_unreadable", text: "" };
    };
    await startUpdate();

    expect(
      isShown(
        "No backup could be made: The app's settings file could not be read, so the backup folder is not known. Choose the backup folder again. Update without a backup?"
      )
    ).toBe(true);
    expect(writes()).toEqual([]);
  });

  it("ends without a change when the connection is lost on the start screen", async () => {
    await openApp();
    await openUpdate();

    await step(() => keyboard.notifications.close());

    expect(dialogOf("Firmware update")).toBeNull();
    expect(isShown("The connection was lost. No firmware was copied.")).toBe(
      true
    );
    expect(isShown(LOST)).toBe(false);
    expect(connectDialogIsOpen()).toBe(true);
  });

  it("ends without a change when the connection is lost during the backup", async () => {
    keyboard.delay((r) => !!r.settings?.backupRead);
    await startUpdate();

    await step(() => keyboard.notifications.close());

    expect(dialogOf("Firmware update")).toBeNull();
    expect(isShown("The connection was lost. No firmware was copied.")).toBe(
      true
    );
    expect(sent("firmware_scan_drives")).toHaveLength(0);
  });

  it("stops asking and polling after a Cancel, and allows edits again", async () => {
    keyboard.onRestart = () => {};
    await startUpdate();
    await later(20_000);
    expect(isShown(/did not show up as a drive/)).toBe(true);
    const held = keyboard.edits().length;

    await clickIn(updateDialog(), "Cancel");
    const before = [sent("firmware_scan_drives").length, infoReads()];
    await later(60_000);

    expect([sent("firmware_scan_drives").length, infoReads()]).toEqual(before);
    expect(isShown(/Update stopped/)).toBe(false);
    await editFirstKey();
    expect(keyboard.edits()).toHaveLength(held + 1);
  });

  it("does not poll the keyboard while it waits for a drive", async () => {
    keyboard.onRestart = () => {};
    await startUpdate();
    await later(20_000);
    const before = infoReads();

    await later(30_000);

    expect(infoReads()).toBe(before);
  });

  it("does not use a keyboard with another serial number", async () => {
    commands.firmware_write = ({ half }) => {
      finishCopy(half);
      if (half === 0) {
        keyboard.serial = Uint8Array.of(9);
      }
      return { status: "complete", synced: true };
    };
    await startUpdate();
    await later(100_000);

    expect(isShown(/The keyboard has not come back/)).toBe(true);
    expect(infoReads()).toBe(0);
    expect(transportAborts.every((a) => a.signal.aborted)).toBe(true);

    await clickIn(updateDialog(), "Close");
    expect(connectDialogIsOpen()).toBe(true);
  });
});

describe("the start screen", () => {
  it("goes on naming the file chosen before when a new one is refused", async () => {
    const identity = { ...TARGET, buildId: "file" };
    const answers: FirmwareChoice[] = [
      { status: "chosen", fileName: "a.uf2", board: "testboard", identity },
      { status: "refused", fileName: "b.uf2", code: "damaged" },
      { status: "failed", fileName: "c.uf2", text: "No access" },
    ];
    commands.firmware_choose_file = () => answers.shift();
    await openApp();
    await openUpdate();

    await clickIn(updateDialog(), "Choose a file…");
    await clickIn(updateDialog(), "Choose a file…");
    expect(
      isShown("b.uf2: This firmware file is damaged or incomplete.")
    ).toBe(true);
    expect(isShown(/^a\.uf2: .* \(file\)$/)).toBe(true);
    await clickIn(updateDialog(), "Choose a file…");
    expect(isShown("c.uf2 could not be read: No access.")).toBe(true);
    expect(isShown(/^a\.uf2: .* \(file\)$/)).toBe(true);

    await clickIn(updateDialog(), "Update");
    await later(3000);
    expect(writes()[0]).toMatchObject({ useChosen: true, buildId: "file" });
  });

  it("goes back to the firmware of the app", async () => {
    commands.firmware_choose_file = () => ({
      status: "chosen",
      fileName: "a.uf2",
      board: "testboard",
      identity: { ...TARGET, buildId: "file" },
    });
    await openApp();
    await openUpdate();
    await clickIn(updateDialog(), "Choose a file…");
    mocks.invoke.mockClear();

    await clickIn(updateDialog(), "Use the app's firmware");

    expect(isShown(/^This app: /)).toBe(true);
    expect(sent("firmware_clear_chosen")).toHaveLength(1);
  });

  it("refuses a file for another keyboard, and drops it on the desktop side", async () => {
    commands.firmware_info = () => [
      testBoard(),
      { ...testBoard(), board: "b2", name: "Two" },
    ];
    commands.firmware_choose_file = () => ({
      status: "chosen",
      fileName: "a.uf2",
      board: "b2",
      identity: { ...TARGET, board: "b2" },
    });
    await openApp();
    await openUpdate();
    mocks.invoke.mockClear();

    await clickIn(updateDialog(), "Choose a file…");

    expect(
      isShown("This firmware is for the Two, not for this keyboard.")
    ).toBe(true);
    expect(isShown(/^This app: /)).toBe(true);
    expect(sent("firmware_clear_chosen")).toHaveLength(1);
  });

  it("has no Update for a keyboard without a settings service", async () => {
    keyboard.info = null;
    await openApp();
    expect(screen.queryByText("Update")).toBeNull();

    await openUpdate();

    expect(isShown("This app has no firmware for this keyboard.")).toBe(true);
    expect(button("Update").disabled).toBe(true);
  });
});

describe("the notice after connecting", () => {
  it.each<[string, Info["firmware"], RegExp | null, boolean]>([
    ["behind", OLD, /firmware is older than this app's\.$/, true],
    ["release 1", undefined, /runs release 1 firmware/, true],
    [
      "different",
      { ...TARGET, buildId: "x" },
      /firmware differs from this app's\.$/,
      true,
    ],
    [
      "newer",
      { ...TARGET, buildId: "x", builtAt: TARGET.builtAt + 1 },
      /firmware is newer than this app's\. Update the app\.$/,
      false,
    ],
    ["the same", TARGET, null, false],
  ])("fits a firmware that is %s", async (_name, firmware, text, hasButton) => {
    keyboard.info!.firmware = firmware;

    await openApp();

    expect(isShown(/^The keyboard('s firmware| runs)/)).toBe(text !== null);
    if (text) {
      expect(isShown(text)).toBe(true);
    }
    expect(screen.queryByText("Update") !== null).toBe(hasButton);
  });

  it("opens the update, which asks to go on without a backup on release 1", async () => {
    keyboard.info!.firmware = undefined;
    keyboard.info!.limits = undefined;
    await openApp();

    await click("Update");
    await clickIn(updateDialog(), "Update");

    expect(
      isShown(
        "No backup could be made: The firmware on the keyboard cannot make one yet. Update without a backup?"
      )
    ).toBe(true);
    await clickIn(updateDialog(), "Update without a backup");
    await later(30_000);
    expect(isShown("Update done.")).toBe(true);
  });
});

describe("a rescue", () => {
  it("starts from the connect screen and copies only after the user agreed", async () => {
    drives[0] = "one";
    await step(() => render(<App />));
    await click("Update firmware…");
    expect(connectDialogIsOpen()).toBe(false);
    await later(5000);

    await clickIn(updateDialog(), "Update");
    await later(5000);
    expect(sent("firmware_scan_drives")).toHaveLength(0);

    await clickIn(updateDialog(), "Update without a backup");
    await later(3000);
    expect(writes().map(({ half }) => half)).toEqual([0]);

    await clickIn(updateDialog(), "Cancel");
    expect(
      isShown(
        "Update stopped. Side half: not updated. Main half: copied completely. Run the update again."
      )
    ).toBe(true);
    expect(connectDialogIsOpen()).toBe(true);
    expect(mocks.connect).not.toHaveBeenCalled();
  });
});
