// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SaveChangesErrorCode } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  FeatureId,
  Info,
  StorageState,
  UsbState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  ErrorConditions,
  MetaError,
  RpcTimeoutError,
} from "@zmkfirmware/zmk-studio-ts-client";
import {
  FakeKeyboard,
  infoWithCombos,
  PLAIN,
  UNLOCK,
} from "./test/fakeKeyboard";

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

// Pick a behavior for the first key, also while the editor is blocked
const editFirstKey = async (behaviorId = UNLOCK) => {
  await click(/^(Plain|Unlock)$/);
  await step(() =>
    fireEvent.change(screen.getByRole("combobox", { name: "Behavior" }), {
      target: { value: String(behaviorId) },
    })
  );
};
const firstKey = () => keyboard.stored[0].bindings[0].behaviorId;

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

  describe("keeps edits out", () => {
    const button = (name: string) =>
      screen.getByLabelText(name).closest("button")!;

    it("while it checks for unsaved changes, until the dialog is cancelled", async () => {
      await openApp(() => (keyboard.unsaved = true));
      await editFirstKey(PLAIN);
      const answer = keyboard.delay((r) => !!r.settings?.getInfo);

      await step(() => mocks.events["quit-requested"]({}));
      await editFirstKey();
      await step(answer);

      expect(dialogIsOpen()).toBe(true);
      expect(keyboard.edits()).toEqual([]);

      await click("Cancel");
      await editFirstKey();
      expect(firstKey()).toBe(UNLOCK);
    });

    it("while the restart is sent", async () => {
      await openApp();
      const answer = keyboard.delay((r) => !!r.settings?.restart);

      await openMenu();
      await click("Restart Side half to bootloader");
      await click("It is on USB, restart");
      await editFirstKey();
      await step(answer);

      expect(commands()).toEqual(["restart 1"]);
      expect(keyboard.edits()).toEqual([]);

      await editFirstKey();
      expect(firstKey()).toBe(UNLOCK);
    });

    it.each(["Save", "Discard"])(
      "during %s, but finishes the edit before it",
      async (name) => {
        await openApp(() => {
          keyboard.unsaved = true;
          // Keep a second unlock key, so no warning opens
          keyboard.stored[0].bindings[1].behaviorId = UNLOCK;
        });
        const answer = keyboard.delay((r) => !!r.keymap?.setLayerBinding);
        await editFirstKey();

        await step(() => fireEvent.click(button(name)));
        expect(button(name).disabled).toBe(true);
        await editFirstKey();
        await step(answer);

        expect(keyboard.edits().length).toBe(1);
        expect(commands()).toEqual([name.toLowerCase()]);

        await editFirstKey(PLAIN);
        expect(keyboard.edits().length).toBe(2);
      }
    );

    it("while the stock settings are restored", async () => {
      await openApp();
      const answer = keyboard.delay((r) => !!r.core?.resetSettings);

      await openMenu();
      await step(() =>
        fireEvent.click(
          screen.getByRole("menuitem", { name: "Restore Stock Settings" })
        )
      );
      await step(() =>
        fireEvent.click(
          screen.getByRole("button", { name: "Restore Stock Settings" })
        )
      );
      await editFirstKey();
      await step(answer);

      expect(keyboard.requests.some((r) => r.core?.resetSettings)).toBe(true);
      expect(keyboard.edits()).toEqual([]);
    });
  });

  describe("with combos", () => {
    const openCombos = async () => {
      await openApp(() => {
        keyboard.info = infoWithCombos(4);
        keyboard.info.lastApplyUs = 2345;
        keyboard.combos.set(0, {
          keyPositions: [0, 1],
          binding: { behaviorId: PLAIN, param1: 0, param2: 0 },
          layerMask: 1,
          windowMs: 50,
          idleMs: 0,
          releaseOnLastKey: false,
          enabled: true,
        });
      });
      await click("Combos");
      await click(/^1\. Plain$/);
    };

    it.each(["close", "quit-requested"])(
      "takes a typed number over before the check on %s",
      async (event) => {
        await openCombos();
        const field = screen.getByLabelText(/Press all keys within/);
        await step(() => field.focus());
        await step(() => fireEvent.change(field, { target: { value: "80" } }));
        expect(keyboard.comboEdits()).toEqual([]);

        await step(() => mocks.events[event]({ preventDefault: vi.fn() }));

        expect(keyboard.combos.get(0)!.windowMs).toBe(80);
        expect(dialogIsOpen()).toBe(true);
        expect(mocks.destroy).not.toHaveBeenCalled();
      }
    );

    it("reads them again after a discard, and undoes nothing before it", async () => {
      await openCombos();
      await click("On");
      expect(keyboard.combos.get(0)!.enabled).toBe(false);

      // The keyboard goes back to its saved combos
      keyboard.combos.get(0)!.enabled = true;
      keyboard.requests.length = 0;
      await step(() =>
        fireEvent.click(screen.getByLabelText("Discard").closest("button")!)
      );

      expect(commands()).toEqual(["discard"]);
      expect(
        keyboard.requests.filter((r) => r.settings?.readSlots)
      ).toHaveLength(1);
      await click(/^1\. Plain$/);
      expect(screen.getByRole<HTMLInputElement>("switch").checked).toBe(true);
      expect(screen.queryByText("Off")).toBeNull();
      expect(
        screen.getByLabelText("Undo").closest("button")!.disabled
      ).toBe(true);
    });

    it("undoes an edit of a combo while the keys are shown", async () => {
      await openCombos();
      await click("On");
      await click("Keys");

      await step(() =>
        fireEvent.click(screen.getByLabelText("Undo").closest("button")!)
      );

      expect(keyboard.combos.get(0)!.enabled).toBe(true);
    });

    it("refuses edits during a save", async () => {
      await openCombos();
      await click("On");
      const answer = keyboard.delay((r) => !!r.keymap?.saveChanges);

      await step(() =>
        fireEvent.click(screen.getByLabelText("Save").closest("button")!)
      );
      await click("On");
      await step(answer);

      expect(keyboard.comboEdits()).toHaveLength(1);
      expect(screen.getByRole<HTMLInputElement>("switch").checked).toBe(false);
    });

    it("tells how long the keyboard took to load its settings", async () => {
      await openCombos();

      await click(/About/);

      expect(screen.getByText("Last settings load: 2.3 ms")).toBeTruthy();
    });
  });

  it("asks after a rename on a stock firmware, whose check does not see it", async () => {
    await openApp(() => {
      keyboard.info = null;
    });
    await step(() =>
      fireEvent.click(document.querySelector(".lucide-pencil")!)
    );
    await step(() =>
      fireEvent.change(screen.getByRole("textbox"), {
        target: { value: "Base" },
      })
    );
    await step(() => {
      const dialog = screen.getByText("New Layer Name").closest("dialog")!;
      fireEvent.click(within(dialog).getByText("Save"));
    });

    await step(() => mocks.events["quit-requested"]({}));
    expect(dialogIsOpen()).toBe(true);
    await click("Discard");
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("does not take a failed info request for a firmware without the service", async () => {
    await openApp(() => {
      mocks.call_rpc.mockImplementation((conn, req) =>
        req.settings?.getInfo
          ? Promise.reject(new MetaError(ErrorConditions.GENERIC))
          : keyboard.call(conn, req)
      );
    });

    expect(screen.queryByText(/has no settings service/)).toBeNull();

    await step(() => mocks.events["quit-requested"]({}));
    expect(
      screen.getByText("The app could not check for unsaved changes.")
    ).toBeTruthy();
    expect(mocks.destroy).not.toHaveBeenCalled();
    await click("Continue anyway");
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("does not open the restart dialog for the next connection", async () => {
    await openApp();
    await openMenu();
    await click("Restart Side half to bootloader");
    expect(screen.getByText("It is on USB, restart")).toBeTruthy();

    await step(() => keyboard.notifications.close());
    const { info } = keyboard;
    keyboard = new FakeKeyboard();
    keyboard.info = info;
    mocks.create_rpc_connection.mockReturnValue(keyboard.conn);
    mocks.call_rpc.mockImplementation(keyboard.call);
    await click("Port");

    expect(screen.getByText("Keyboard")).toBeTruthy();
    expect(screen.queryByText("It is on USB, restart")).toBeNull();
  });

  it("closes while locked, and leaves the changes on the keyboard", async () => {
    await openApp(() => (keyboard.unsaved = true));
    await step(() => keyboard.setLocked(true));

    await step(() => mocks.events["close"]({ preventDefault: vi.fn() }));
    await click("Leave them on the keyboard");

    expect(commands()).toEqual([]);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("saves after an unlock while the dialog is open", async () => {
    await openApp(() => (keyboard.unsaved = true));
    await step(() => keyboard.setLocked(true));
    await step(() => mocks.events["close"]({ preventDefault: vi.fn() }));
    expect(screen.queryByText("Discard")).toBeNull();

    await step(() => keyboard.setLocked(false));
    await click("Save");

    expect(commands()).toEqual(["save"]);
    expect(mocks.destroy).toHaveBeenCalledTimes(1);
  });

  it("closes the connection when a request gets no answer", async () => {
    await openApp();
    mocks.call_rpc.mockRejectedValue(new RpcTimeoutError(10));

    await openMenu();

    expect(transportAbort.signal.aborted).toBe(true);
    expect(
      screen.getAllByText(
        "The keyboard did not answer. The connection was closed."
      ).length
    ).toBeGreaterThan(0);
    expect(screen.queryByText(LOST)).toBeNull();
  });
});
