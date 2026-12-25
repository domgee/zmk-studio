// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SaveChangesErrorCode } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  FeatureId,
  Info,
  StorageState,
  UsbState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { FakeKeyboard } from "./test/fakeKeyboard";

const mocks = vi.hoisted(() => ({
  create_rpc_connection: vi.fn(),
  call_rpc: vi.fn(),
  connect: vi.fn(),
  destroy: vi.fn(async () => {}),
  events: {} as Record<string, (event: any) => void>,
}));

vi.mock("@zmkfirmware/zmk-studio-ts-client", async (original) => ({
  ...(await original<object>()),
  create_rpc_connection: mocks.create_rpc_connection,
}));
vi.mock("./rpc/logging", async (original) => ({
  ...(await original<object>()),
  call_rpc: mocks.call_rpc,
}));
vi.mock("./tauri/ble", () => ({
  list_devices: async () => [],
  connect: vi.fn(),
}));
vi.mock("./tauri/serial", () => ({
  list_devices: async () => [{ id: "1", label: "Port" }],
  connect: mocks.connect,
}));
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

import App from "./App";

const LOST = /The connection to the keyboard was lost/;

let keyboard: FakeKeyboard;
let transportAbort: AbortController;

const flush = () => new Promise((r) => setTimeout(r, 10));

async function step(action: () => unknown) {
  await act(async () => {
    action();
    await flush();
  });
}

const click = (text: string | RegExp) =>
  step(() => fireEvent.click(screen.getAllByText(text)[0]));

async function openApp(prepare?: () => void) {
  prepare?.();
  await step(() => render(<App />));
  await click("Port");
  keyboard.requests.length = 0;
}

const openMenu = () => click("Keyboard");
const dialogIsOpen = () => screen.queryByText("Unsaved changes") !== null;

// Get the requests that change something, in the order they were sent
const commands = () =>
  keyboard.requests.flatMap(({ keymap, settings }) => {
    if (keymap?.saveChanges) {
      return "save";
    }

    if (keymap?.discardChanges) {
      return "discard";
    }

    return settings?.restart ? `restart ${settings.restart.half}` : [];
  });

describe("App", () => {
  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(console, "log").mockImplementation(() => {});
    mocks.destroy.mockClear();

    keyboard = new FakeKeyboard();
    keyboard.info = Info.fromPartial({
      features: [{ id: FeatureId.FEATURE_COMBOS }],
      halves: [
        { id: 0, name: "Main", connected: true, canRestart: true, usb: UsbState.USB_POWER_ONLY },
        { id: 1, name: "Side", connected: true, canRestart: true },
      ],
    });
    transportAbort = new AbortController();
    mocks.connect.mockResolvedValue({ abortController: transportAbort });
    mocks.create_rpc_connection.mockReturnValue(keyboard.conn);
    mocks.call_rpc.mockImplementation(keyboard.call);
  });

  it("discards before it disconnects", async () => {
    await openApp(() => (keyboard.unsaved = true));

    await openMenu();
    await click("Disconnect");
    expect(dialogIsOpen()).toBe(true);
    expect(transportAbort.signal.aborted).toBe(false);

    await click("Discard");

    expect(commands()).toEqual(["discard"]);
    expect(transportAbort.signal.aborted).toBe(true);
    expect(screen.queryByText(LOST)).toBeNull();
  });

  it.each(["close", "quit-requested"])(
    "asks on %s and then destroys the window",
    async (event) => {
      await openApp(() => (keyboard.unsaved = true));
      const preventDefault = vi.fn();

      await step(() => mocks.events[event]({ preventDefault }));
      expect(dialogIsOpen()).toBe(true);
      await click("Cancel");
      expect(mocks.destroy).not.toHaveBeenCalled();

      await step(() => mocks.events[event]({ preventDefault }));
      await click("Save");

      expect(commands()).toEqual(["save"]);
      expect(mocks.destroy).toHaveBeenCalledTimes(1);
    }
  );

  it("quits at once without a keyboard", async () => {
    await step(() => render(<App />));

    await step(() => mocks.events["quit-requested"]({}));

    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("keeps the dialog open with the reason when the save fails", async () => {
    await openApp(() => {
      keyboard.unsaved = true;
      keyboard.saveError = SaveChangesErrorCode.SAVE_CHANGES_ERR_GENERIC;
      keyboard.info!.storageState = StorageState.STORAGE_CORRUPT;
    });

    await openMenu();
    await click("Disconnect");
    await click("Save");

    expect(dialogIsOpen()).toBe(true);
    expect(screen.getByText(/it is damaged/)).toBeTruthy();
    expect(transportAbort.signal.aborted).toBe(false);
  });

  it("discards before it restarts another half, and stays connected", async () => {
    await openApp(() => (keyboard.unsaved = true));

    await openMenu();
    await click("Restart Side half to bootloader");
    expect(screen.queryByText(/not connected to a computer/)).toBeNull();
    await click("It is on USB, restart");
    await click("Discard");

    expect(commands()).toEqual(["discard", "restart 1"]);
    expect(
      screen.getAllByText("Restart command sent to the Side half.").length
    ).toBeGreaterThan(0);
    expect(transportAbort.signal.aborted).toBe(false);
  });

  it("closes the connection after the restart of the half that answers", async () => {
    await openApp(() => (keyboard.unsaved = true));

    await openMenu();
    await click("Restart Main half to bootloader");
    expect(screen.getByText(/not connected to a computer/)).toBeTruthy();
    await click("It is on USB, restart");
    await click("Discard");
    await step(() => keyboard.notifications.close());

    expect(commands()).toEqual(["discard", "restart 0"]);
    expect(transportAbort.signal.aborted).toBe(true);
    expect(
      screen.getAllByText(/This connection closes now\./).length
    ).toBeGreaterThan(0);
    expect(screen.queryByText(LOST)).toBeNull();
  });

  it("tells when the connection is lost", async () => {
    await openApp();

    await step(() => keyboard.notifications.close());

    expect(screen.getAllByText(LOST).length).toBeGreaterThan(0);
    expect(transportAbort.signal.aborted).toBe(true);
  });

  it("shows only the key editor for a firmware without the settings service", async () => {
    await openApp(() => {
      keyboard.info = null;
      keyboard.unsaved = true;
    });

    expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual([
      "Keys",
    ]);
    expect(screen.getByText(/has no settings service/)).toBeTruthy();

    await openMenu();
    expect(screen.queryByText(/to bootloader/)).toBeNull();
    await click("Disconnect");
    expect(dialogIsOpen()).toBe(true);
  });
});
