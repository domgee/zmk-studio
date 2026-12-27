// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SaveChangesErrorCode } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  FeatureId,
  Info,
  LedPreviewResponse,
  StorageState,
  UsbState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  ErrorConditions,
  MetaError,
  RpcTimeoutError,
} from "@zmkfirmware/zmk-studio-ts-client";
import { KEY_ACTIONS_ID } from "./behaviors/behaviorIds";
import { slotBinding } from "./dualFunction/model";
import {
  DUAL_FUNCTION_BEHAVIORS,
  FakeKeyboard,
  infoWithBackup,
  infoWithCombos,
  infoWithDualFunction,
  infoWithLed,
  LED_KEY_COUNT,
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
vi.mock("./tauri/firmware", () => ({ readFirmwareInfo: async () => [] }));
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
const restoreStockSettings = async () => {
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
};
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
    expect(screen.queryByText(/Discard loads the built-in keymap/)).toBeNull();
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
    const dialog = screen.getByText("Unsaved changes").closest("dialog")!;
    expect(within(dialog).getByText(/it is damaged/)).toBeTruthy();
    expect(
      within(dialog).getByText(/Discard loads the built-in keymap/)
    ).toBeTruthy();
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

  it.each([
    ["offers backup and restore", 160, "testboard", null],
    ["offers neither without a chunk size", 0, "testboard", "true"],
    ["offers neither without a board id", 160, "", "true"],
  ])("%s", async (_name, recordChunkBytes, board, disabled) => {
    await openApp(() => {
      keyboard.info = infoWithBackup();
      keyboard.info.limits!.recordChunkBytes = recordChunkBytes;
      keyboard.info.firmware!.board = board;
    });

    await openMenu();

    expect(
      ["Back up…", "Restore from backup…"].map((name) =>
        screen.getByRole("menuitem", { name }).getAttribute("aria-disabled")
      )
    ).toEqual([disabled, disabled]);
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

        // A discard brings back the old key
        await editFirstKey(firstKey() === PLAIN ? UNLOCK : PLAIN);
        expect(keyboard.edits().length).toBe(2);
      }
    );

    it("while the stock settings are restored", async () => {
      await openApp();
      const answer = keyboard.delay((r) => !!r.core?.resetSettings);

      await restoreStockSettings();
      await editFirstKey();
      await step(answer);

      expect(keyboard.requests.some((r) => r.core?.resetSettings)).toBe(true);
      expect(keyboard.edits()).toEqual([]);
    });
  });

  describe("tells about the settings storage", () => {
    const BUILT_IN = /may be using its built-in keymap/;
    const CURRENT = /current settings stay until the keyboard restarts or you discard/;
    const NOT_DELETED = /Your saved settings were not deleted/;

    const setState = (state: StorageState) =>
      (keyboard.info!.storageState = state);
    const save = () =>
      step(() =>
        fireEvent.click(screen.getByLabelText("Save").closest("button")!)
      );
    const infoReads = () =>
      keyboard.requests.filter((r) => r.settings?.getInfo).length;

    // Answer matching requests with an error, after the storage broke
    const breakStorageDuring = (
      matches: (req: Parameters<FakeKeyboard["call"]>[1]) => boolean
    ) =>
      mocks.call_rpc.mockImplementation((conn, req) => {
        if (!matches(req)) {
          return keyboard.call(conn, req);
        }

        setState(StorageState.STORAGE_CORRUPT);
        return Promise.reject(new MetaError(ErrorConditions.GENERIC));
      });

    it("on connect, until the stock settings are restored", async () => {
      await openApp(() => setState(StorageState.STORAGE_CORRUPT));
      expect(screen.getByText(BUILT_IN)).toBeTruthy();

      await editFirstKey();
      expect(screen.getByText(BUILT_IN)).toBeTruthy();

      setState(StorageState.STORAGE_READY);
      await restoreStockSettings();
      expect(screen.queryByText(/storage cannot be used/)).toBeNull();
    });

    it("after a save that is refused", async () => {
      await openApp(() => (keyboard.unsaved = true));
      expect(screen.queryByText(CURRENT)).toBeNull();

      keyboard.saveError = SaveChangesErrorCode.SAVE_CHANGES_ERR_GENERIC;
      setState(StorageState.STORAGE_CORRUPT);
      await save();

      expect(screen.getByText(CURRENT)).toBeTruthy();
    });

    it("after a save that ends in an error", async () => {
      await openApp(() => (keyboard.unsaved = true));
      breakStorageDuring((req) => !!req.keymap?.saveChanges);

      await save();

      expect(screen.getByText(CURRENT)).toBeTruthy();
      expect(
        screen.getAllByText("The keyboard could not carry out the request.")
      ).not.toHaveLength(0);
    });

    it("after a restore that fails, and reads the keymap again", async () => {
      await openApp(() => setState(StorageState.STORAGE_MOUNT_FAILED));
      expect(screen.getByText(NOT_DELETED)).toBeTruthy();
      keyboard.resetFails = true;

      await restoreStockSettings();

      expect(screen.getByText(/storage cannot be used/)).toBeTruthy();
      expect(screen.queryByText(NOT_DELETED)).toBeNull();
      expect(
        screen.getAllByText("The keyboard could not restore its stock settings.")
      ).not.toHaveLength(0);
      expect(keyboard.requests.some((r) => r.keymap?.getKeymap)).toBe(true);
    });

    it("after a restore that ends in an error", async () => {
      await openApp();
      breakStorageDuring((req) => !!req.core?.resetSettings);

      await restoreStockSettings();

      expect(screen.getByText(/storage cannot be used/)).toBeTruthy();
    });

    it("without asking the keyboard again and again", async () => {
      await openApp(() => setState(StorageState.STORAGE_CORRUPT));

      vi.useFakeTimers();
      try {
        await act(() => vi.advanceTimersByTimeAsync(60_000));
      } finally {
        vi.useRealTimers();
      }

      expect(infoReads()).toBe(0);
    });

    it("in lines that can be dismissed for a cut off save and unreadable settings", async () => {
      await openApp(() => {
        keyboard.info!.lastSaveInterrupted = true;
        keyboard.info!.unreadableRecords = 2;
      });

      for (const text of [
        "The last save was cut off, so check your latest changes.",
        "Some saved settings could not be read. They show their built-in version.",
      ]) {
        // The closed unlock dialog lists the notices too
        const line = screen.getAllByText(text)[0].closest("li")!;
        await step(() => fireEvent.click(within(line).getByLabelText("Dismiss")));
        expect(screen.queryByText(text)).toBeNull();
      }
      expect(screen.queryByText(/storage cannot be used/)).toBeNull();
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

    it("drops an unfinished new combo with a discard", async () => {
      keyboard.unsaved = true;
      await openCombos();
      await click("Add combo");
      expect(screen.getByRole("region", { name: /^New combo/ })).toBeTruthy();

      await step(() =>
        fireEvent.click(screen.getByLabelText("Discard").closest("button")!)
      );

      expect(commands()).toEqual(["discard"]);
      expect(screen.getByText("Select a combo or add one.")).toBeTruthy();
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

  describe("with dual-function keys", () => {
    const DUAL = String(KEY_ACTIONS_ID);
    const keyAt = (position: number) => keyboard.stored[0].bindings[position];
    const selectKey = (position: number) =>
      step(() =>
        fireEvent.click(document.querySelectorAll("button.group")[position])
      );
    const choose = (index: number, behaviorId: number | string) =>
      step(() =>
        fireEvent.change(
          screen.getAllByRole("combobox", { name: "Behavior" })[index],
          { target: { value: String(behaviorId) } }
        )
      );
    // Give the key a tap and hold that need a slot
    const makeSlotKey = async (position: number) => {
      await selectKey(position);
      await choose(0, DUAL);
      await choose(1, PLAIN);
      await choose(2, PLAIN);
    };
    const undoButton = () =>
      screen.getByLabelText<HTMLButtonElement>("Undo").closest("button")!;

    // Lose the connection and open it again
    const reconnect = async () => {
      await step(() => keyboard.notifications.close());
      mocks.connect.mockResolvedValue({
        abortController: new AbortController(),
      });
      mocks.create_rpc_connection.mockReturnValue({
        notification_readable: new ReadableStream({
          start: (controller) => {
            keyboard.notifications = controller;
          },
        }),
      });
      await click("Port");
    };

    // Leave a slot that only the undo history refers to
    const leaveSlotInHistory = async () => {
      await openApp(() => {
        keyboard.info = infoWithDualFunction();
        keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
      });
      await makeSlotKey(0);
      expect(keyAt(0)).toEqual(slotBinding(0));
      await choose(0, UNLOCK);
      await makeSlotKey(1);
      expect(keyAt(1)).toEqual(slotBinding(1));
    };

    it("goes back to the saved keys with a discard, and uses their slots again", async () => {
      await leaveSlotInHistory();

      await step(() =>
        fireEvent.click(screen.getByLabelText("Discard").closest("button")!)
      );

      expect(commands()).toEqual(["discard"]);
      expect([keyAt(0), keyAt(1)].map((b) => b.behaviorId)).toEqual([
        PLAIN,
        PLAIN,
      ]);
      expect(undoButton().disabled).toBe(true);
      await makeSlotKey(2);
      expect(keyAt(2)).toEqual(slotBinding(0));
    });

    const openWithSlotKey = () =>
      openApp(() => {
        keyboard.info = infoWithDualFunction();
        keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
        keyboard.stored[0].bindings[0] = slotBinding(0);
        const plain = { behaviorId: PLAIN, param1: 0, param2: 0 };
        keyboard.keyActions.set(0, { tap: plain, hold: plain });
      });
    const shownIds = () =>
      screen
        .getAllByRole<HTMLSelectElement>("combobox", { name: "Behavior" })
        .map(({ value }) => value);

    it("keeps an edit without an answer while another section is open", async () => {
      await openWithSlotKey();
      await selectKey(0);
      const answer = keyboard.delay((r) => !!r.settings?.writeSlot);
      await choose(1, UNLOCK);

      await click("Combos");
      await click("Keys");
      await selectKey(0);
      expect(shownIds()).toEqual([DUAL, String(UNLOCK), String(PLAIN)]);
      await choose(2, UNLOCK);
      await step(answer);

      const { tap, hold } = keyboard.keyActions.get(0)!;
      expect([tap, hold].map((a) => a!.behaviorId)).toEqual([UNLOCK, UNLOCK]);
    });

    it("forgets an edit without an answer when the connection is lost", async () => {
      await openWithSlotKey();
      mocks.call_rpc.mockImplementation((conn, req) =>
        req.settings?.writeSlot
          ? new Promise(() => {})
          : keyboard.call(conn, req)
      );
      await selectKey(0);
      await choose(1, UNLOCK);

      await reconnect();

      await selectKey(0);
      expect(shownIds()).toEqual([DUAL, String(PLAIN), String(PLAIN)]);
    });

    it("keeps the keys over a lost connection, and uses free slots again", async () => {
      await leaveSlotInHistory();
      await reconnect();

      await selectKey(1);
      expect(shownIds()).toEqual([DUAL, String(PLAIN), String(PLAIN)]);
      expect(undoButton().disabled).toBe(true);
      await makeSlotKey(2);
      expect([keyAt(1), keyAt(2)]).toEqual([slotBinding(1), slotBinding(0)]);
    });
  });

  describe("ends the preview that an earlier app left on the LEDs", () => {
    const useKeyboard = (info: Info) => {
      keyboard = new FakeKeyboard(LED_KEY_COUNT);
      keyboard.info = info;
      keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
      keyboard.previewLayer = 1;
      mocks.create_rpc_connection.mockReturnValue(keyboard.conn);
      mocks.call_rpc.mockImplementation(keyboard.call);
    };
    const connect = () => click("Port");
    const openAndConnect = async () => {
      await step(() => render(<App />));
      await connect();
    };
    const notices = () => screen.queryAllByRole("button", { name: "Dismiss" });

    it("once after it connects", async () => {
      useKeyboard(infoWithLed());
      await openAndConnect();
      expect(keyboard.previewLayer).toBeUndefined();

      await step(() => keyboard.setLocked(true));
      await step(() => keyboard.setLocked(false));
      expect(keyboard.previews()).toEqual([undefined]);
    });

    it("once the keyboard is unlocked", async () => {
      useKeyboard(infoWithLed());
      keyboard.locked = true;
      await openAndConnect();
      expect(keyboard.previews()).toEqual([]);

      await step(() => keyboard.setLocked(false));

      expect(keyboard.previews()).toEqual([undefined]);
      expect(keyboard.previewLayer).toBeUndefined();
    });

    it("before it shows a layer in the section that is opened right away", async () => {
      useKeyboard(infoWithLed());
      const answer = keyboard.delay((r) => !!r.settings?.ledPreview);
      await openAndConnect();
      await click("LEDs");
      expect(keyboard.previews()).toEqual([]);

      await step(answer);

      expect(keyboard.previews()).toEqual([undefined, 0]);
      expect(keyboard.previewLayer).toBe(0);
    });

    it("without a word when it fails", async () => {
      useKeyboard(infoWithLed());
      keyboard.previewStatus = LedPreviewResponse.LED_PREVIEW_ERR_GENERIC;

      await openAndConnect();

      expect(keyboard.previewLayer).toBeUndefined();
      expect(notices()).toEqual([]);
    });

    it("but asks nothing of a firmware without LED settings", async () => {
      useKeyboard(infoWithDualFunction());

      await openAndConnect();

      expect(screen.queryByRole("tab", { name: "LEDs" })).toBeNull();
      expect(keyboard.previews()).toEqual([]);
    });
  });

  describe("shows the layer that is edited on the LEDs", () => {
    const openLeds = async () => {
      keyboard = new FakeKeyboard(LED_KEY_COUNT);
      keyboard.info = infoWithLed();
      keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
      mocks.create_rpc_connection.mockReturnValue(keyboard.conn);
      mocks.call_rpc.mockImplementation(keyboard.call);
      await openApp();
      await click("LEDs");
    };
    const quit = () => step(() => mocks.events["quit-requested"]({}));
    const disconnect = async () => {
      await openMenu();
      await step(() =>
        fireEvent.click(screen.getByRole("menuitem", { name: "Disconnect" }))
      );
    };

    it("until another section is opened", async () => {
      await openLeds();
      expect(keyboard.previewLayer).toBe(0);
      await click("L1");
      expect(keyboard.previewLayer).toBe(1);

      await click("Keys");

      expect(keyboard.previews()).toEqual([0, 1, undefined]);
    });

    it("again after an unlock and after a discard", async () => {
      await openLeds();
      await step(() => keyboard.setLocked(true));
      expect(keyboard.previewLayer).toBeUndefined();
      await step(() => keyboard.setLocked(false));
      expect(keyboard.previews()).toEqual([0, 0]);

      keyboard.requests.length = 0;
      await click("Fill layer");
      await step(() =>
        fireEvent.click(screen.getByLabelText("Discard").closest("button")!)
      );

      expect(keyboard.previews()).toEqual([0]);
      expect(keyboard.previewLayer).toBe(0);
    });

    it("until the app disconnects", async () => {
      await openLeds();
      await disconnect();

      expect(keyboard.previews()).toEqual([0, undefined]);
      expect(screen.queryByRole("tab", { name: "LEDs" })).toBeNull();
    });

    it("until the app quits", async () => {
      await openLeds();
      await quit();

      expect(keyboard.previews()).toEqual([0, undefined]);
      expect(mocks.destroy).toHaveBeenCalledTimes(1);
    });

    it("and takes a colour that is still edited over before the check on quit", async () => {
      await openLeds();
      await step(() =>
        fireEvent.change(screen.getByLabelText("Change this colour"), {
          target: { value: "#010203" },
        })
      );
      expect(keyboard.slotEdits()).toEqual([]);

      await quit();

      expect(keyboard.ledPalette.slice(3, 6)).toEqual([1, 2, 3]);
      expect(dialogIsOpen()).toBe(true);
    });

    describe.each(["Quit", "Disconnect"])("and never after %s", (way) => {
      it.each(["Save", "Discard"])("with %s", async (choice) => {
        await openLeds();
        await click("Fill layer");
        if (way === "Quit") {
          await quit();
        } else {
          await disconnect();
        }
        expect(dialogIsOpen()).toBe(true);

        await click(choice);
        await step(() => {});

        expect(commands()).toEqual([choice.toLowerCase()]);
        expect(keyboard.previewLayer).toBeUndefined();
        expect(keyboard.previews().length).toBeGreaterThan(1);
        expect(keyboard.previews().at(-1)).toBeUndefined();
        expect(mocks.destroy).toHaveBeenCalledTimes(way === "Quit" ? 1 : 0);
      });
    });

    describe("while a colour is edited", () => {
      const field = () =>
        screen.getByLabelText<HTMLInputElement>("Colour value");
      const enterColor = () =>
        step(() => {
          field().focus();
          fireEvent.change(field(), { target: { value: "#010203" } });
        });
      const press = (name: string) =>
        step(() => {
          const target = screen.getByLabelText(name);
          fireEvent.pointerDown(target, { button: 0 });
          field().blur();
          fireEvent.pointerUp(target, { button: 0 });
          fireEvent.click(target);
        });

      it("undoes the step before it with Undo, and leaves Redo", async () => {
        await openLeds();
        await click("Fill layer");
        const filled = keyboard.ledColors.get(0);
        await enterColor();

        await press("Undo");
        expect(keyboard.slotEdits()).toHaveLength(2);
        expect(keyboard.ledColors.get(0)).not.toEqual(filled);
        expect(field().value).not.toBe("#010203");

        await enterColor();
        await press("Redo");
        expect(keyboard.ledColors.get(0)).toEqual(filled);
        expect(keyboard.slotEdits()).toHaveLength(3);
      });

      it.each([
        ["the keyboard locks", () => keyboard.setLocked(true), []],
        [
          "the connection is lost",
          () => keyboard.notifications.close(),
          [LOST],
        ],
      ])("drops it without a word when %s", async (_, end, expected) => {
        await openLeds();
        await enterColor();

        await step(end);

        expect(keyboard.slotEdits()).toEqual([]);
        const notices = screen
          .queryAllByRole("button", { name: "Dismiss" })
          .map((dismiss) => dismiss.closest("li")!.textContent);
        // The dialog to connect shows them once more
        expect([...new Set(notices)]).toEqual(
          expected.map((text) => expect.stringMatching(text))
        );
      });
    });

    it("and quits also when the keyboard does not answer", async () => {
      await openLeds();
      keyboard.delay((r) => r.settings?.ledPreview?.active === false);

      await quit();
      expect(mocks.destroy).not.toHaveBeenCalled();

      await act(async () => {
        await new Promise((r) => setTimeout(r, 550));
      });
      expect(mocks.destroy).toHaveBeenCalledTimes(1);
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
