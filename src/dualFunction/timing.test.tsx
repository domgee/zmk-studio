// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import {
  FeatureId,
  type HoldTapOptions,
  ReadSlotsStatus,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { MOD_TAP_ID } from "../behaviors/behaviorIds";
import {
  DUAL_FUNCTION_BEHAVIORS,
  FakeKeyboard,
  infoWithDualFunction,
} from "../test/fakeKeyboard";

const call_rpc = vi.hoisted(() => vi.fn());
vi.mock("../rpc/logging", () => ({ call_rpc }));

import { DeviceProvider } from "../device/DeviceContext";
import Keyboard from "../keyboard/Keyboard";
import { NoticeList, NoticesProvider, useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { LockStateContext } from "../rpc/LockStateContext";
import { UndoRedo, UndoRedoContext, useUndoRedo } from "../undoRedo";
import { USE_GLOBAL } from "./options";
import { TimingSection } from "./TimingSection";

const DEFAULTS: HoldTapOptions = {
  mode: 0,
  chordalHold: 0,
  speculativeHold: 0,
  retroTapping: 0,
  holdMs: 200,
  quickTapMs: 0,
  priorIdleMs: 0,
  flowMs: 0,
};

let keyboard: FakeKeyboard;
let history: UndoRedo;

function Harness({ connection }: { connection: { conn: any } }) {
  history = useUndoRedo(useNotices().report);

  return (
    <ConnectionContext.Provider value={connection}>
      <LockStateContext.Provider
        value={LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED}
      >
        <UndoRedoContext.Provider value={history}>
          <DeviceProvider>
            <NoticeList />
            <div data-testid="keys">
              <Keyboard />
            </div>
            <TimingSection />
          </DeviceProvider>
        </UndoRedoContext.Provider>
      </LockStateContext.Provider>
    </ConnectionContext.Provider>
  );
}

async function open() {
  await act(async () => {
    render(
      <NoticesProvider>
        <Harness connection={{ conn: keyboard.conn }} />
      </NoticesProvider>
    );
    await new Promise((r) => setTimeout(r, 10));
  });
}

async function run(doAction: () => unknown) {
  await act(async () => {
    doAction();
    await history.idle();
  });
}

const undo = () => run(() => history.undo());
const click = (element: HTMLElement) => run(() => fireEvent.click(element));
const enter = (field: HTMLElement, value: string) =>
  run(() => {
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  });

const section = () =>
  within(screen.getByRole("region", { name: "Dual-function keys" }));
const selectKey = (position: number) =>
  click(
    screen.getByTestId("keys").querySelectorAll<HTMLElement>("button.group")[
      position
    ]
  );
const row = (title: string) =>
  within(
    within(screen.getByTestId("keys")).getByRole("group", { name: title })
  );
const ownValue = (title: string) =>
  row(title).getByLabelText("Own value") as HTMLInputElement;
const isOn = (element: HTMLElement) => (element as HTMLInputElement).checked;

beforeEach(() => {
  call_rpc.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  keyboard = new FakeKeyboard();
  keyboard.info = infoWithDualFunction();
  keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
  keyboard.stored[0].bindings[1] = {
    behaviorId: MOD_TAP_ID,
    param1: 0x700e1,
    param2: 0x70004,
  };
  call_rpc.mockImplementation(keyboard.call);
});

describe("the options of all dual-function keys", () => {
  it("are one request and one undo step per change", async () => {
    await open();

    const steps: [() => Promise<void>, Partial<HoldTapOptions>][] = [
      [
        () => enter(section().getByLabelText(/^Hold time/), "250"),
        { holdMs: 250 },
      ],
      [
        () => click(section().getByLabelText(/^Hold on other key press/)),
        { mode: 1 },
      ],
      [() => click(section().getByLabelText("Quick tap")), { quickTapMs: 150 }],
      [
        () => enter(section().getByLabelText(/^Within/), "90"),
        { quickTapMs: 90 },
      ],
      [() => click(section().getByLabelText("Quick tap")), { quickTapMs: 0 }],
      [
        () => click(section().getByLabelText("Pause in typing")),
        { priorIdleMs: 150 },
      ],
      [
        () => click(section().getByLabelText("Chordal Hold")),
        { chordalHold: 1 },
      ],
      [
        () => click(section().getByLabelText("Speculative Hold")),
        { speculativeHold: 1 },
      ],
      [
        () => enter(section().getByLabelText(/^Flow term/), "120"),
        { flowMs: 120 },
      ],
      [
        () => click(section().getByLabelText("Retro Tapping")),
        { retroTapping: 1 },
      ],
    ];

    let expected = DEFAULTS;
    const states = [expected];
    for (const [step, changes] of steps) {
      keyboard.requests.length = 0;
      await step();

      expected = { ...expected, ...changes };
      states.push(expected);
      expect(keyboard.slotEdits()).toEqual([
        { writeSlot: { feature: 4, slot: 0, holdTapOptions: expected } },
      ]);
    }

    for (const state of states.reverse().slice(1)) {
      await undo();
      expect(keyboard.holdTapGlobal).toEqual(state);
    }
    expect(history.canUndo).toBe(false);
  });

  it("stay within the limits of the keyboard", async () => {
    await open();

    for (const value of ["1", "9999"]) {
      await enter(section().getByLabelText(/^Hold time/), value);
    }
    await enter(section().getByLabelText(/^Flow term/), "9999");

    expect(
      keyboard
        .slotEdits()
        .map(({ writeSlot }) => writeSlot?.holdTapOptions)
        .map((o) => [o?.holdMs, o?.flowMs])
    ).toEqual([
      [10, 0],
      [1500, 0],
      [1500, 240],
    ]);
  });

  it("show a change before the answer, and keep both of two quick ones", async () => {
    await open();
    const answer = keyboard.delay((r) => !!r.settings?.writeSlot);

    for (const name of ["Chordal Hold", "Retro Tapping"]) {
      await act(async () => {
        fireEvent.click(section().getByLabelText(name));
      });
      expect(isOn(section().getByLabelText(name))).toBe(true);
    }
    await run(answer);

    expect(keyboard.holdTapGlobal).toEqual({
      ...DEFAULTS,
      chordalHold: 1,
      retroTapping: 1,
    });
  });

  it("go back to the keyboard's values when a change is refused", async () => {
    await open();
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_INVALID_TIMING;

    await enter(section().getByLabelText(/^Hold time/), "300");

    expect(screen.getByText("The keyboard refused these times.")).toBeTruthy();
    expect(
      (section().getByLabelText(/^Hold time/) as HTMLInputElement).value
    ).toBe("200");
    expect(history.canUndo).toBe(false);
  });

  it("can be read again after a failed read", async () => {
    let isBroken = true;
    call_rpc.mockImplementation((conn, req) =>
      isBroken &&
      req.settings?.readSlots?.feature === FeatureId.FEATURE_HOLD_TAP_GLOBAL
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
    expect(
      screen.queryByRole("region", { name: "Dual-function keys" })
    ).toBeNull();

    isBroken = false;
    await act(async () => {
      fireEvent.click(screen.getByText("Read again"));
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(section().getByLabelText(/^Hold time/)).toBeTruthy();
  });
});

describe("the timing of a key position", () => {
  const TITLE = "Timing for this key position (all layers)";

  it("is only there for a dual-function key", async () => {
    await open();
    await selectKey(0);
    expect(screen.queryByRole("group", { name: TITLE })).toBeNull();

    await selectKey(1);
    expect(screen.getByRole("group", { name: TITLE })).toBeTruthy();
  });

  it("shows the global values until it gets its own", async () => {
    keyboard.holdTapGlobal = { ...DEFAULTS, holdMs: 230, chordalHold: 1 };
    await open();
    await selectKey(1);

    const field = () =>
      row("Hold time").getByRole("spinbutton") as HTMLInputElement;
    expect([field().value, field().disabled]).toEqual(["230", true]);
    expect(isOn(row("Chordal Hold").getByRole("switch"))).toBe(true);

    await click(ownValue("Hold time"));
    expect(keyboard.holdTapPositions.get(1)).toEqual({
      ...USE_GLOBAL,
      holdMs: 230,
    });

    await enter(field(), "310");
    await click(ownValue("Chordal Hold"));
    await click(row("Chordal Hold").getByRole("switch"));
    expect(keyboard.holdTapPositions.get(1)).toEqual({
      ...USE_GLOBAL,
      holdMs: 310,
      chordalHold: 0,
    });
    expect(keyboard.holdTapGlobal.holdMs).toBe(230);
  });

  it("is cleared with its last own value, and comes back with undo", async () => {
    const own = { ...USE_GLOBAL, mode: 2 };
    keyboard.holdTapPositions.set(1, own);
    await open();
    await selectKey(1);
    expect(ownValue("When another key is pressed").checked).toBe(true);

    await click(ownValue("When another key is pressed"));
    expect(keyboard.slotEdits()).toEqual([
      { clearSlot: { feature: 5, slot: 1 } },
    ]);

    await undo();
    expect(keyboard.holdTapPositions.get(1)).toEqual(own);
  });

  it("starts with an undo that clears it", async () => {
    await open();
    await selectKey(1);
    await click(ownValue("Quick tap"));
    expect(keyboard.holdTapPositions.get(1)).toEqual({
      ...USE_GLOBAL,
      quickTapMs: 0,
    });

    await undo();
    expect(keyboard.holdTapPositions.size).toBe(0);
  });
});
