// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import {
  FeatureId,
  ReadSlotsStatus,
  type Slot,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  BATTERY_PERCENTAGE,
  defaultLedOptions,
  DUAL_FUNCTION_BEHAVIORS,
  FakeKeyboard,
  infoWithLed,
  LED_KEY_COUNT,
} from "../test/fakeKeyboard";

const call_rpc = vi.hoisted(() => vi.fn());
vi.mock("../rpc/logging", () => ({ call_rpc }));

import { DeviceProvider } from "../device/DeviceContext";
import Keyboard from "../keyboard/Keyboard";
import { NoticeList, NoticesProvider, useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { LockStateContext } from "../rpc/LockStateContext";
import { UndoRedo, UndoRedoContext, useUndoRedo } from "../undoRedo";
import { LedSection } from "./LedSection";

const NONE = 255;
const REFUSED = "The keyboard refused the colours.";

let keyboard: FakeKeyboard;
let history: UndoRedo;
let setView: (view: { section?: "leds" | "keys"; connection?: object }) => void;

function Harness({
  section,
  connection,
}: {
  section: string;
  connection: { conn: any };
}) {
  history = useUndoRedo(useNotices().report);

  return (
    <ConnectionContext.Provider value={connection}>
      <LockStateContext.Provider
        value={LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED}
      >
        <UndoRedoContext.Provider value={history}>
          <DeviceProvider>
            <NoticeList />
            {section === "leds" ? <LedSection /> : <Keyboard />}
          </DeviceProvider>
        </UndoRedoContext.Provider>
      </LockStateContext.Provider>
    </ConnectionContext.Provider>
  );
}

const settle = () => new Promise((r) => setTimeout(r, 10));

async function open() {
  let view = { section: "leds", connection: { conn: keyboard.conn } };
  const element = () => (
    <NoticesProvider>
      <Harness {...view} />
    </NoticesProvider>
  );

  await act(async () => {
    const { rerender } = render(element());
    setView = (changes) => {
      view = { ...view, ...changes } as typeof view;
      rerender(element());
    };
    await settle();
  });
  keyboard.requests.length = 0;
}

async function run(doAction: () => unknown) {
  await act(async () => {
    doAction();
    await history.idle();
  });
}

const show = (section: "leds" | "keys") =>
  act(async () => {
    setView({ section });
    await settle();
  });

const undo = () => run(() => history.undo());
const click = (element: HTMLElement) => run(() => fireEvent.click(element));
const button = (name: string) => screen.getByRole("button", { name });
const keys = () =>
  Array.from(document.querySelectorAll<HTMLElement>("button.group"));
const colorNames = () =>
  keys().map((key) => key.getAttribute("aria-label")?.split(", ").at(-1));

const down = (key: number) =>
  fireEvent.pointerDown(keys()[key], { button: 0, buttons: 1 });
const enter = (key: number) =>
  fireEvent.pointerEnter(keys()[key], { buttons: 1 });

// Drag over keys and let the button go outside the layout
const drag = ([first, ...others]: number[]) => {
  act(() => {
    down(first);
  });
  others.forEach((key) => act(() => void enter(key)));
  act(() => {
    fireEvent.pointerUp(document.body);
  });
};
const paint = (...positions: number[]) => run(() => drag(positions));

const choose = (group: string, index: number) =>
  click(
    within(screen.getByRole("radiogroup", { name: group })).getAllByRole(
      "radio"
    )[index]
  );
const chooseColor = (color: number) =>
  choose("Colour", color === NONE ? 16 : color);
const selectLayer = (name: string) =>
  click(within(screen.getByRole("list", { name: "Layers" })).getByText(name));

const selectLayerTab = (name: string) => click(screen.getAllByText(name)[0]);

// Get the colours of a layer with these at the first keys
const colors = (...first: number[]) =>
  Array.from({ length: LED_KEY_COUNT }, (_, i) => first[i] ?? NONE);
const writes = () => keyboard.slotEdits().map(({ writeSlot }) => writeSlot);

beforeEach(() => {
  call_rpc.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  keyboard = new FakeKeyboard(LED_KEY_COUNT);
  keyboard.info = infoWithLed();
  keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS, BATTERY_PERCENTAGE);
  call_rpc.mockImplementation(keyboard.call);
});

describe("painting", () => {
  it("is one write and one undo step per stroke, also when the button goes up outside", async () => {
    await open();
    await chooseColor(3);

    await paint(0, 1, 2, 1);

    expect(writes()).toHaveLength(1);
    expect(keyboard.ledColors.get(0)).toEqual(colors(3, 3, 3));
    expect(colorNames().slice(0, 4)).toEqual([
      "#330000",
      "#330000",
      "#330000",
      "No colour",
    ]);

    await undo();
    expect(keyboard.ledColors.get(0)).toEqual(colors());
    expect(history.canUndo).toBe(false);
  });

  it("shows the stroke before the button goes up, and sends nothing until then", async () => {
    await open();
    await chooseColor(3);

    act(() => {
      down(0);
      enter(1);
    });

    expect(colorNames().slice(0, 3)).toEqual([
      "#330000",
      "#330000",
      "No colour",
    ]);
    expect(writes()).toEqual([]);
  });

  it("ends a stroke whose button went up unseen", async () => {
    await open();
    await chooseColor(3);

    await run(() => {
      down(0);
      fireEvent.pointerEnter(keys()[1], { buttons: 0 });
      enter(2);
    });

    expect(keyboard.ledColors.get(0)).toEqual(colors(3));
  });

  it("ends a stroke when the window loses the focus", async () => {
    await open();
    await chooseColor(3);

    await run(() => {
      down(0);
      enter(1);
      fireEvent.blur(window);
      enter(2);
    });

    expect(keyboard.ledColors.get(0)).toEqual(colors(3, 3));
    expect(writes()).toHaveLength(1);
  });

  it("drops a stroke that the system cancels", async () => {
    await open();

    await run(() => {
      down(0);
      fireEvent.pointerCancel(document.body);
      fireEvent.pointerUp(document.body);
    });

    expect(writes()).toEqual([]);
    expect(colorNames()[0]).toBe("No colour");
  });

  it.each([
    ["the second button", { button: 2 }],
    ["Control", { button: 0, ctrlKey: true }],
  ])("does not start with %s", async (_, init) => {
    await open();

    await run(() => {
      fireEvent.pointerDown(keys()[0], { ...init, buttons: 1 });
      fireEvent.pointerUp(document.body);
    });

    expect(writes()).toEqual([]);
  });

  it("works from the computer's keyboard, and not twice for a click", async () => {
    await open();
    await chooseColor(3);

    await run(() => fireEvent.click(keys()[4], { detail: 0 }));
    await run(() => fireEvent.click(keys()[5], { detail: 1 }));

    expect(keyboard.ledColors.get(0)![4]).toBe(3);
    expect(writes()).toHaveLength(1);
  });

  it("takes a colour away, and sends nothing when nothing changes", async () => {
    keyboard.ledColors.set(0, colors(3, 4));
    await open();
    await chooseColor(NONE);

    await paint(0);
    await paint(0, 5);

    expect(keyboard.ledColors.get(0)).toEqual(colors(NONE, 4));
    expect(writes()).toHaveLength(1);
  });

  it("keeps the second of two quick strokes when the first is refused", async () => {
    await open();
    await chooseColor(3);
    const answer = keyboard.delay((r) => !!r.settings?.writeSlot);
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS;

    drag([0]);
    drag([1]);
    expect(colorNames().slice(0, 2)).toEqual(["#330000", "#330000"]);
    await run(answer);

    expect(keyboard.ledColors.get(0)).toEqual(colors(NONE, 3));
    expect(colorNames().slice(0, 2)).toEqual(["No colour", "#330000"]);
    expect(screen.getByText(REFUSED)).toBeTruthy();

    await undo();
    expect(keyboard.ledColors.get(0)).toEqual(colors());
  });

  it("undoes only the second of two strokes", async () => {
    await open();
    await chooseColor(3);
    await paint(0);
    await paint(1);

    await undo();

    expect(keyboard.ledColors.get(0)).toEqual(colors(3));
  });
});

describe("a whole layer", () => {
  it("is filled, cleared and copied, each in one undo step", async () => {
    keyboard.ledColors.set(0, colors(1, 2));
    keyboard.ledColors.set(1, colors(7));
    await open();
    await chooseColor(5);

    await click(button("Copy"));
    expect(keyboard.ledColors.get(1)).toEqual(colors(1, 2));

    await click(button("Fill layer"));
    const filled = Array.from({ length: LED_KEY_COUNT }, () => 5);
    expect(keyboard.ledColors.get(0)).toEqual(filled);

    await click(button("Clear layer"));
    expect(keyboard.ledColors.get(0)).toEqual(colors());
    expect(writes()).toHaveLength(3);

    await undo();
    expect(keyboard.ledColors.get(0)).toEqual(filled);
    await undo();
    expect(keyboard.ledColors.get(0)).toEqual(colors(1, 2));
    await undo();
    expect(keyboard.ledColors.get(1)).toEqual(colors(7));
  });

  it("is copied with the strokes that are not answered yet", async () => {
    await open();
    await chooseColor(3);
    const answer = keyboard.delay((r) => !!r.settings?.writeSlot);

    drag([0]);
    await act(async () => {
      fireEvent.click(button("Copy"));
    });
    await run(answer);

    expect(keyboard.ledColors.get(1)).toEqual(colors(3));
  });

  it("is chosen in the list, which changes no layers", async () => {
    keyboard.ledColors.set(1, colors(7));
    await open();

    await selectLayer("L1");

    expect(colorNames()[0]).toBe("#770000");
    expect(screen.queryByLabelText("Add layer")).toBeNull();
    expect(screen.queryByLabelText("Remove layer")).toBeNull();
    await click(button("Clear layer"));
    expect(writes()[0]?.slot).toBe(1);
  });
});

describe("a colour of the palette", () => {
  const picker = () =>
    screen.getByLabelText<HTMLInputElement>("Change this colour");
  const pick = (value: string) =>
    act(async () => {
      fireEvent.change(picker(), { target: { value } });
    });
  const stored = (index: number) =>
    keyboard.ledPalette.slice(index * 3, index * 3 + 3);

  beforeEach(async () => {
    keyboard.ledColors.set(0, colors(2));
    await open();
    await chooseColor(2);
  });

  it("changes every key that uses it while it is edited, and is written once at the end", async () => {
    await pick("#00ff00");
    await pick("#0000ff");
    expect(colorNames()[0]).toBe("Blue");
    expect(writes()).toEqual([]);

    await run(() => picker().blur());

    expect(stored(2)).toEqual([0, 0, 255]);
    expect(colorNames()[0]).toBe("Blue");
    expect(writes()).toHaveLength(1);

    await undo();
    expect(stored(2)).toEqual([34, 0, 0]);
    expect(colorNames()[0]).toBe("#220000");
  });

  it("goes back with Escape", async () => {
    await pick("#00ff00");

    await run(() => fireEvent.keyDown(picker(), { key: "Escape" }));
    await run(() => picker().blur());

    expect(writes()).toEqual([]);
    expect(picker().value).toBe("#220000");
  });

  it("is written before the click that ends the edit", async () => {
    await pick("#00ff00");

    await paint(1);

    expect(writes().map((w) => w?.feature)).toEqual([
      FeatureId.FEATURE_LED_PALETTE,
      FeatureId.FEATURE_LED_COLORS,
    ]);
  });

  it("is written when the section is left", async () => {
    await pick("#00ff00");

    await show("keys");

    expect(stored(2)).toEqual([0, 255, 0]);
    expect(writes()).toHaveLength(1);
  });

  it("stays in the edit while only the window loses the focus", async () => {
    picker().focus();
    await pick("#00ff00");

    // The browser keeps the active element then
    await run(() => fireEvent.focusOut(picker()));

    expect(writes()).toEqual([]);
  });

  describe("entered as text", () => {
    const field = () => screen.getByLabelText<HTMLInputElement>("Colour value");
    const HINT = "Enter a colour like #FF8000.";
    const type = (value: string) =>
      act(async () => {
        field().focus();
        fireEvent.change(field(), { target: { value } });
      });
    const press = (key: string) =>
      run(() => fireEvent.keyDown(field(), { key }));

    it("is written once with Enter", async () => {
      expect(field().value).toBe("#220000");

      await type("#00FF");
      expect(colorNames()[0]).toBe("#220000");
      await type("00FF00");
      expect(picker().value).toBe("#00ff00");
      await press("Enter");
      await run(() => field().blur());

      expect(stored(2)).toEqual([0, 255, 0]);
      expect(writes()).toHaveLength(1);
      expect(field().value).toBe("#00FF00");
    });

    it("is written when the field is left, but not for the picker beside it", async () => {
      await type("#00ff00");
      await run(() => picker().focus());
      expect(writes()).toEqual([]);

      await run(() => button("Fill layer").focus());
      expect(stored(2)).toEqual([0, 255, 0]);
      expect(writes()).toHaveLength(1);
    });

    it("goes back with Escape", async () => {
      await type("#00ff00");
      await press("Escape");
      await run(() => field().blur());

      expect(writes()).toEqual([]);
      expect(field().value).toBe("#220000");
    });

    it("is refused when it is no colour, until it is corrected or another colour is chosen", async () => {
      await type("green");
      await run(() => field().blur());
      expect(screen.getByText(HINT)).toBeTruthy();
      expect(field().value).toBe("green");

      await type("#00ff0");
      expect(screen.queryByText(HINT)).toBeNull();
      await press("Enter");
      expect(screen.getByText(HINT)).toBeTruthy();

      await chooseColor(3);
      expect(screen.queryByText(HINT)).toBeNull();
      expect(field().value).toBe("#330000");
      expect(writes()).toEqual([]);
    });
  });
});

describe("the turn-off time", () => {
  const time = () =>
    screen.getByLabelText<HTMLInputElement>("Time without use");
  const enterTime = (value: string) =>
    run(() => {
      fireEvent.change(time(), { target: { value } });
      fireEvent.blur(time());
    });
  const setUnit = (value: string) =>
    run(() =>
      fireEvent.change(screen.getByLabelText("Unit"), { target: { value } })
    );
  const RANGE = "The time must be between 5 seconds and 60 minutes.";

  it("is set in seconds or minutes, and never with the switch", async () => {
    await open();
    expect(time().value).toBe("30");

    await enterTime("45");
    expect(keyboard.ledOptions.timeoutS).toBe(45);
    await setUnit("minutes");
    expect(keyboard.ledOptions.timeoutS).toBe(45 * 60);

    await click(screen.getByRole("switch"));
    expect(keyboard.ledOptions.timeoutS).toBe(0);
    expect(screen.queryByLabelText("Time without use")).toBeNull();

    await click(screen.getByRole("switch"));
    expect(keyboard.ledOptions.timeoutS).toBe(30);
    for (const timeoutS of [0, 45 * 60, 45, 30]) {
      await undo();
      expect(keyboard.ledOptions.timeoutS).toBe(timeoutS);
    }
  });

  it("tells its range and sends nothing outside it", async () => {
    await open();

    for (const value of ["4", "3601", ""]) {
      await enterTime(value);
      expect(screen.getByText(RANGE)).toBeTruthy();
    }
    expect(writes()).toEqual([]);

    await enterTime("5");
    expect(screen.queryByText(RANGE)).toBeNull();
    expect(keyboard.ledOptions.timeoutS).toBe(5);
  });

  it("goes back when the keyboard refuses it", async () => {
    await open();
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_INVALID_TIMING;

    await enterTime("45");

    expect(screen.getByText(RANGE)).toBeTruthy();
    expect(time().value).toBe("30");
  });

  it("keeps what is typed while a time is refused", async () => {
    await open();
    const answer = keyboard.delay((r) => !!r.settings?.writeSlot);
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_INVALID_TIMING;
    act(() => {
      fireEvent.change(time(), { target: { value: "45" } });
      fireEvent.blur(time());
    });

    const field = time();
    act(() => {
      field.focus();
      fireEvent.change(field, { target: { value: "50" } });
    });
    await run(answer);

    expect(time()).toBe(field);
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe("50");
    expect(keyboard.ledOptions.timeoutS).toBe(30);

    await run(() => fireEvent.keyDown(field, { key: "Enter" }));
    expect(keyboard.ledOptions.timeoutS).toBe(50);
  });
});

describe("the battery key", () => {
  it("is put on a key for either half, which its face tells", async () => {
    await open();
    await show("keys");
    await click(keys()[0]);
    await run(() =>
      fireEvent.change(screen.getByRole("combobox", { name: "Behavior" }), {
        target: { value: String(BATTERY_PERCENTAGE.id) },
      })
    );
    const binding = () => keyboard.stored[0].bindings[0];
    expect(binding()).toMatchObject({
      behaviorId: BATTERY_PERCENTAGE.id,
      param1: 0,
    });
    expect(keys()[0].textContent).toBe("BatteryLeft");

    const half = screen.getByRole("option", { name: "Right" }).parentElement!;
    await run(() => fireEvent.change(half, { target: { value: "1" } }));

    expect(binding()).toMatchObject({
      behaviorId: BATTERY_PERCENTAGE.id,
      param1: 1,
    });
    expect(keys()[0].textContent).toBe("BatteryRight");
  });

  it("gets its colours, with a background that can be off", async () => {
    await open();

    await choose("Tens", 1);
    await choose("Ones", 2);
    await choose("Two equal digits", 3);
    await choose("Other keys", 4);
    expect(keyboard.ledOptions).toEqual({
      ...defaultLedOptions(),
      tensColor: 1,
      onesColor: 2,
      bothColor: 3,
      backgroundColor: 4,
    });

    await choose("Other keys", 16);
    expect(keyboard.ledOptions.backgroundColor).toBe(NONE);
  });

  it("gets its digit keys in the order of the clicks, in one write", async () => {
    await open();
    await click(button("Choose the digit keys"));

    for (const key of [11, 10, 3]) {
      await click(keys()[key]);
    }
    expect(keys()[10].textContent).toBe("1");
    expect(screen.getByRole("status").textContent).toContain(
      "The next digit is 3."
    );

    // Take the last one back, and try one that is in use
    await click(keys()[3]);
    await click(keys()[11]);
    expect(screen.getByRole("status").textContent).toBe(
      "Pick ten different keys. The next digit is 2."
    );
    expect(writes()).toEqual([]);

    for (const key of [9, 8, 7, 6, 5, 4, 3, 2]) {
      await click(keys()[key]);
    }

    expect(keyboard.ledOptions.digitPositions).toEqual([
      11, 10, 9, 8, 7, 6, 5, 4, 3, 2,
    ]);
    expect(writes()).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "Digit keys" })).toBeNull();

    await undo();
    expect(keyboard.ledOptions).toEqual(defaultLedOptions());
  });

  it("keeps its digit keys on Cancel", async () => {
    await open();
    await click(button("Choose the digit keys"));
    await click(keys()[3]);

    await click(button("Cancel"));

    expect(writes()).toEqual([]);
    expect(screen.queryByRole("region", { name: "Digit keys" })).toBeNull();
  });
});

describe("the LED settings", () => {
  it("can be read again after a failed read", async () => {
    let isBroken = true;
    call_rpc.mockImplementation((conn, req) =>
      isBroken &&
      req.settings?.readSlots?.feature === FeatureId.FEATURE_LED_PALETTE
        ? Promise.resolve({
            requestId: 0,
            settings: {
              readSlots: {
                status: ReadSlotsStatus.READ_ERR_INVALID_RANGE,
                slots: [],
              },
            },
          })
        : keyboard.call(conn, req)
    );
    await open();
    expect(keys()).toEqual([]);

    isBroken = false;
    await act(async () => {
      fireEvent.click(button("Read again"));
      await settle();
    });
    expect(keys()).toHaveLength(LED_KEY_COUNT);
  });

  it.each([
    [
      "lacks a layer",
      FeatureId.FEATURE_LED_COLORS,
      (slots: Slot[]) => slots.slice(0, 1),
    ],
    [
      "has another number of keys",
      FeatureId.FEATURE_LED_COLORS,
      (slots: Slot[]) =>
        slots.map(({ slot }) => ({
          slot,
          ledLayerColors: { colors: Uint8Array.of(NONE) },
        })),
    ],
    [
      "has another number of palette colours",
      FeatureId.FEATURE_LED_PALETTE,
      () => [{ slot: 0, ledPalette: { rgb: Uint8Array.of(1, 2, 3) } }],
    ],
    [
      "has another number of digit keys",
      FeatureId.FEATURE_LED_OPTIONS,
      () => [
        {
          slot: 0,
          ledOptions: { ...defaultLedOptions(), digitPositions: [1] },
        },
      ],
    ],
  ])("can be read again when the answer %s", async (_, feature, change) => {
    let isBroken = true;
    call_rpc.mockImplementation(async (conn, req) => {
      const resp = await keyboard.call(conn, req);
      const answer = resp.settings?.readSlots;
      if (isBroken && answer && req.settings?.readSlots?.feature === feature) {
        answer.slots = change(answer.slots);
      }

      return resp;
    });
    await open();
    expect(keys()).toEqual([]);

    isBroken = false;
    await act(async () => {
      fireEvent.click(button("Read again"));
      await settle();
    });
    expect(keys()).toHaveLength(LED_KEY_COUNT);
  });

  it("are read again after a discard", async () => {
    keyboard.ledColors.set(0, colors(2));
    await open();
    await chooseColor(3);
    await paint(0);

    await act(async () => {
      await keyboard.call(keyboard.conn, { keymap: { discardChanges: true } });
      // The app hands out the same connection again to make every part read its data
      setView({ connection: { conn: keyboard.conn } });
      await settle();
    });

    expect(colorNames()[0]).toBe("#220000");
  });

  it("come back with a removed layer, also after another one was added meanwhile", async () => {
    keyboard.ledColors.set(1, colors(7));
    await open();
    await selectLayer("L1");
    await chooseColor(3);
    await paint(1);

    await show("keys");
    await click(screen.getByLabelText("Remove layer"));
    keyboard.nextLayerId = 5;
    keyboard.ledColors.set(5, colors(9));
    await click(screen.getByLabelText("Add layer"));

    await show("leds");
    expect(colorNames()[0]).toBe("No colour");
    await chooseColor(3);
    await paint(0);
    expect(keyboard.ledColors.get(5)).toEqual(colors(3));

    for (let i = 0; i < 3; i++) {
      await undo();
    }
    await selectLayer("L1");
    expect(colorNames().slice(0, 2)).toEqual(["#770000", "#330000"]);

    await undo();
    expect(keyboard.ledColors.get(1)).toEqual(colors(7));
  });

  it.each([
    ["Fill layer", "L1"],
    ["Copy", "L1"],
    ["Copy", "L0"],
  ])(
    "do not reach a new layer that took the id of a removed one with %s on %s",
    async (name, shown) => {
      keyboard.ledColors.set(0, colors(7));
      await open();
      await show("keys");
      await selectLayerTab("L1");
      const answer = keyboard.delay((r) => !!r.keymap?.removeLayer);
      await act(async () => {
        fireEvent.click(screen.getByLabelText("Remove layer"));
        fireEvent.click(screen.getByLabelText("Add layer"));
      });
      await show("leds");
      await act(async () => {
        fireEvent.click(
          within(screen.getByRole("list", { name: "Layers" })).getByText(shown)
        );
      });
      await act(async () => {
        fireEvent.click(button(name));
      });

      await run(answer);

      expect(keyboard.order).toEqual([0, 1]);
      expect(writes()).toEqual([]);
      expect(keyboard.ledColors.get(0)).toEqual(colors(7));
      expect(
        screen.getByText("The layer is not in the keymap anymore.")
      ).toBeTruthy();
    }
  );
});
