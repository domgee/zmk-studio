// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import type { BehaviorBinding } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  FeatureId,
  ReadSlotsStatus,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  KEY_ACTIONS_ID,
  KEY_PRESS_ID,
  LAYER_TAP_ID,
  MOD_TAP_ID,
  MOMENTARY_LAYER_ID,
} from "../behaviors/behaviorIds";
import type { Combo } from "../combos/model";
import {
  DUAL_FUNCTION_BEHAVIORS,
  FakeKeyboard,
  infoWithCombos,
  infoWithDualFunction,
  KEYMAP_FILE_HOLD_TAP,
  PLAIN,
  UNLOCK,
} from "../test/fakeKeyboard";

const call_rpc = vi.hoisted(() => vi.fn());
vi.mock("../rpc/logging", () => ({ call_rpc }));

import { CombosSection } from "../combos/CombosSection";
import { DeviceProvider } from "../device/DeviceContext";
import Keyboard from "../keyboard/Keyboard";
import { NoticeList, NoticesProvider, useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { LockStateContext } from "../rpc/LockStateContext";
import { UndoRedo, UndoRedoContext, useUndoRedo } from "../undoRedo";
import {
  COMBOS_UNREAD_TEXT,
  HISTORY_CLEARED_TEXT,
  KEY_ACTIONS_UNREAD_TEXT,
  NO_ROOM_TEXT,
  NOT_READ_YET_TEXT,
  slotBinding,
  UNREADABLE_TEXT,
} from "./model";

const A = 0x70004;
const B = 0x70005;
const LEFT_SHIFT = 0x700e1;

const action = (behaviorId: number, param1 = 0, param2 = 0) => ({
  behaviorId,
  param1,
  param2,
});
const key = (usage: number) => action(KEY_PRESS_ID, usage);
const plain = action(PLAIN);

// Needs a slot, since the hold is no key and no layer
const inSlot = (tap: number) => ({ tap: key(tap), hold: plain });

let keyboard: FakeKeyboard;
let history: UndoRedo;

interface HarnessProps {
  connection: { conn: any };
  lockState: LockState;
}

function Harness({ connection, lockState }: HarnessProps) {
  history = useUndoRedo(useNotices().report);

  return (
    <ConnectionContext.Provider value={connection}>
      <LockStateContext.Provider value={lockState}>
        <UndoRedoContext.Provider value={history}>
          <DeviceProvider>
            <NoticeList />
            <div data-testid="keys">
              <Keyboard />
            </div>
            <div data-testid="combos">
              <CombosSection />
            </div>
          </DeviceProvider>
        </UndoRedoContext.Provider>
      </LockStateContext.Provider>
    </ConnectionContext.Provider>
  );
}

const flush = () => new Promise((r) => setTimeout(r, 10));

async function open(answer = keyboard.call) {
  call_rpc.mockImplementation(answer);
  let connection = { conn: keyboard.conn };
  let lockState = LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED;
  const tree = () => (
    <NoticesProvider>
      <Harness connection={connection} lockState={lockState} />
    </NoticesProvider>
  );

  const { rerender } = render(tree());
  const update = () =>
    act(async () => {
      rerender(tree());
      await flush();
    });
  await update();

  return {
    lockAndUnlock: async () => {
      lockState = LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED;
      await update();
      lockState = LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED;
      await update();
    },
    // Do what the app does after a discard
    reload: async () => {
      history.reset();
      connection = { conn: keyboard.conn };
      await update();
    },
  };
}

const FAILED_READ = {
  requestId: 0,
  settings: {
    readSlots: { status: ReadSlotsStatus.READ_ERR_INVALID_RANGE, slots: [] },
  },
};

const openWithoutCombos = (
  answer: Promise<object> = Promise.resolve(FAILED_READ)
) =>
  open((conn, req) =>
    req.settings?.readSlots?.feature === FeatureId.FEATURE_COMBOS
      ? (answer as ReturnType<FakeKeyboard["call"]>)
      : keyboard.call(conn, req)
  );

async function run(doAction: () => unknown) {
  await act(async () => {
    doAction();
    await history.idle();
  });
}

const undo = () => run(() => history.undo());
const redo = () => run(() => history.redo());

const keys = () => within(screen.getByTestId("keys"));
const selectKey = (position: number) =>
  run(() =>
    fireEvent.click(
      screen.getByTestId("keys").querySelectorAll<HTMLElement>("button.group")[
        position
      ]
    )
  );

type Scope = ReturnType<typeof within>;

const outer = (scope: Scope = keys()) =>
  scope.getAllByRole("combobox", { name: "Behavior" })[0] as HTMLSelectElement;
const part = (title: "Tap" | "Hold", scope: Scope = keys()) =>
  within(scope.getByRole("group", { name: title }));

const choose = (select: HTMLElement, behaviorId: number) =>
  run(() =>
    fireEvent.change(select, { target: { value: String(behaviorId) } })
  );
const chooseDual = (scope?: Scope) => choose(outer(scope), KEY_ACTIONS_ID);
const choosePart = (title: "Tap" | "Hold", behaviorId: number, scope?: Scope) =>
  choose(outer(part(title, scope)), behaviorId);
const toggleShift = (title: "Tap" | "Hold", scope?: Scope) =>
  run(() =>
    fireEvent.click(
      part(title, scope).getByRole("checkbox", { name: "L Shift" })
    )
  );
const choices = (select: HTMLSelectElement) =>
  [...select.options].map((o) => o.textContent);

const setKey = (position: number, binding: BehaviorBinding, layer = 0) => {
  keyboard.stored[layer].bindings[position] = binding;
};
const keyOf = (position: number, layer = 0) =>
  keyboard.stored[layer].bindings[position];
// Give the key a tap and hold that need a slot
const makeSlotKey = async (position: number) => {
  await selectKey(position);
  await chooseDual();
  await choosePart("Tap", PLAIN);
  await choosePart("Hold", PLAIN);
};

// Choose without waiting for the keyboard
const chooseUnanswered = (find: () => HTMLElement, behaviorId: number) =>
  act(async () => {
    fireEvent.change(find(), { target: { value: String(behaviorId) } });
  });
const makeUnansweredSlotKey = async () => {
  await chooseUnanswered(outer, KEY_ACTIONS_ID);
  await chooseUnanswered(() => outer(part("Tap")), PLAIN);
  await chooseUnanswered(() => outer(part("Hold")), PLAIN);
};

// Name the requests that change something, in the order they were sent
const edits = () =>
  keyboard.requests.flatMap(({ keymap, settings }) => {
    if (keymap?.setLayerBinding) {
      const { keyPosition, binding } = keymap.setLayerBinding;
      return { key: keyPosition, binding };
    }

    const write = settings?.writeSlot;
    if (write?.keyActions) {
      return { slot: write.slot, ...write.keyActions };
    }

    return write?.combo ? { combo: write.slot, ...write.combo } : [];
  });
const shown = (text: string) => screen.queryByText(text) !== null;

beforeEach(() => {
  call_rpc.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  keyboard = new FakeKeyboard();
  keyboard.info = infoWithDualFunction();
  keyboard.behaviors.push(...DUAL_FUNCTION_BEHAVIORS);
});

describe("the editor of a dual-function key", () => {
  it("shows Mod-Tap, Layer-Tap and a slot key as tap and hold", async () => {
    setKey(0, action(MOD_TAP_ID, LEFT_SHIFT, A));
    setKey(1, action(LAYER_TAP_ID, 1, A));
    setKey(2, slotBinding(1));
    keyboard.keyActions.set(1, { tap: plain, hold: action(UNLOCK) });
    await open();

    for (const [position, tap, hold] of [
      [0, KEY_PRESS_ID, KEY_PRESS_ID],
      [1, KEY_PRESS_ID, MOMENTARY_LAYER_ID],
      [2, PLAIN, UNLOCK],
    ]) {
      await selectKey(position);
      expect(outer().selectedOptions[0].textContent).toBe("Dual-function");
      expect(outer(part("Tap")).value).toBe(String(tap));
      expect(outer(part("Hold")).value).toBe(String(hold));
    }
    expect(edits()).toEqual([]);
  });

  it("offers one kind of dual-function key, and only allowed taps and holds", async () => {
    await open();
    await selectKey(0);
    expect(choices(outer())).toEqual([
      "Dual-function",
      "Key Press",
      "Magic",
      "Momentary Layer",
      "Plain",
      "Studio Unlock",
    ]);

    await chooseDual();
    for (const title of ["Tap", "Hold"] as const) {
      expect(choices(outer(part(title)))).toEqual([
        "Key Press",
        "Momentary Layer",
        "Plain",
        "Studio Unlock",
      ]);
    }
  });

  it("starts with the key press of the key and sends nothing until both sides are complete", async () => {
    setKey(0, key(A));
    await open();
    await selectKey(0);

    await chooseDual();
    expect(
      part("Tap").getByRole<HTMLInputElement>("combobox", { name: /^Key/ })
        .value
    ).toBe("Keyboard A");
    expect(
      shown("Choose a tap and a hold. The keyboard gets both together.")
    ).toBe(true);
    await choosePart("Tap", PLAIN);
    expect(edits()).toEqual([]);

    await choosePart("Hold", UNLOCK);
    expect(edits()).toHaveLength(2);
    expect(
      shown("Choose a tap and a hold. The keyboard gets both together.")
    ).toBe(false);
  });

  it("goes back to the plain key without a request", async () => {
    await open();
    await selectKey(0);
    await chooseDual();
    await choose(outer(), PLAIN);

    expect(keys().queryByRole("group", { name: "Tap" })).toBeNull();
    expect(edits()).toEqual([]);
  });

  it("does not keep an unfinished choice for the next key", async () => {
    setKey(0, action(MOD_TAP_ID, LEFT_SHIFT, A));
    setKey(1, action(MOD_TAP_ID, LEFT_SHIFT, B));
    await open();
    await selectKey(0);
    await choose(outer(), KEY_PRESS_ID);
    await selectKey(1);

    expect(outer().value).toBe(String(KEY_ACTIONS_ID));
    expect(edits()).toEqual([]);
  });

  it("tells that the timing of a key from the keymap file is fixed", async () => {
    setKey(0, action(KEYMAP_FILE_HOLD_TAP));
    await open();
    await selectKey(0);

    expect(
      keys().getByText(/defined in the keyboard's keymap file/)
    ).toBeTruthy();
    expect(outer().value).toBe(String(KEYMAP_FILE_HOLD_TAP));

    await selectKey(1);
    expect(keys().queryByText(/keymap file/)).toBeNull();
  });

  it("is the plain one for a firmware without such keys", async () => {
    keyboard.info = infoWithCombos(3);
    setKey(0, action(MOD_TAP_ID, LEFT_SHIFT, A));
    await open();
    await selectKey(0);

    expect(choices(outer())).toContain("Mod-Tap");
    expect(outer().selectedOptions[0].textContent).toBe("Mod-Tap");
    expect(keys().queryByRole("group", { name: "Tap" })).toBeNull();
  });

  it("keeps an action that the firmware lacks while the other side changes", async () => {
    const missing = action(0x1234, 5, 6);
    setKey(0, slotBinding(0));
    keyboard.keyActions.set(0, { tap: missing, hold: plain });
    await open();
    await selectKey(0);

    await choosePart("Hold", UNLOCK);
    await choosePart("Tap", PLAIN);
    await undo();

    expect(keyboard.keyActions.get(0)).toEqual({
      tap: missing,
      hold: action(UNLOCK),
    });
  });
});

it("shows the tap on the key and the hold in its corner", async () => {
  setKey(0, action(LAYER_TAP_ID, 1, A));
  setKey(1, slotBinding(0));
  setKey(2, slotBinding(1));
  keyboard.keyActions.set(0, { tap: plain, hold: key(B) });
  await open();

  const first = keys().getByRole("button", { name: "Key 1, tap A, hold L1" });
  expect(first.textContent).toBe("L1");
  expect(within(first).getByLabelText("A")).toBeTruthy();
  const second = keys().getByRole("button", {
    name: "Key 2, tap Plain, hold B",
  });
  expect(second.textContent).toBe("BPlain");
  // An empty slot, without its number
  const empty = keys().getByRole("button", { name: "Key 3, Dual-function" });
  expect(empty.textContent).toBe("Dual");
});

it("shows the modifiers of a tap on the key", async () => {
  setKey(0, action(LAYER_TAP_ID, 1, 0x02000000 | A));
  await open();

  const shortcut = keys().getByRole("button", {
    name: "Key 1, tap L Shift + A, hold L1",
  });
  expect(shortcut.textContent).toBe("L1L Shift + A");
});

it("shows no slot number on the keys to pick for a combo", async () => {
  setKey(0, slotBinding(1));
  setKey(1, slotBinding(2));
  keyboard.keyActions.set(1, inSlot(A));
  await open();
  await run(() => fireEvent.click(screen.getByText("Add combo")));

  const picker = within(screen.getByTestId("combos"));
  expect(
    picker.getByRole("button", { name: "Key 1, tap A, hold Plain" })
  ).toBeTruthy();
  expect(
    picker.getByRole("button", { name: "Key 2, Dual-function" })
  ).toBeTruthy();
});

describe("when the taps and holds cannot be read", () => {
  it("the editor offers to read them again", async () => {
    setKey(0, slotBinding(0));
    keyboard.keyActions.set(0, inSlot(A));
    let isBroken = true;
    await open((conn, req) =>
      isBroken &&
      req.settings?.readSlots?.feature === FeatureId.FEATURE_KEY_ACTIONS
        ? Promise.resolve(FAILED_READ)
        : keyboard.call(conn, req)
    );
    expect(shown(KEY_ACTIONS_UNREAD_TEXT)).toBe(true);

    // A new pair that needs a slot tells what to do too
    await makeSlotKey(1);
    expect(shown(NOT_READ_YET_TEXT)).toBe(false);
    expect(edits()).toEqual([]);

    await selectKey(0);
    isBroken = false;
    await act(async () => {
      fireEvent.click(keys().getByText("Read again"));
      await flush();
    });

    expect(outer(part("Hold")).value).toBe(String(PLAIN));
    expect(keys().queryByText("Read again")).toBeNull();
  });
});

describe("an edit of a key", () => {
  it.each([
    [
      "a dual-function choice",
      plain,
      () => makeUnansweredSlotKey(),
      slotBinding(0),
    ],
    [
      "a plain choice",
      plain,
      () => chooseUnanswered(outer, UNLOCK),
      action(UNLOCK),
    ],
  ])(
    "that goes back before the answer to %s is sent too",
    async (_name, original, firstEdit, firstBinding) => {
      // Keep a second unlock key, so no warning opens
      setKey(4, action(UNLOCK));
      setKey(0, original);
      await open();
      await selectKey(0);
      const answer = keyboard.delay(
        (r) => !!r.settings?.writeSlot || !!r.keymap?.setLayerBinding
      );

      await firstEdit();
      await chooseUnanswered(outer, original.behaviorId);
      await run(answer);

      expect(edits().filter((e) => "key" in e)).toEqual([
        { key: 0, binding: firstBinding },
        { key: 0, binding: original },
      ]);
      expect(keyOf(0)).toEqual(original);
      expect(outer().value).toBe(String(original.behaviorId));

      await undo();
      expect(keyOf(0)).toEqual(firstBinding);
    }
  );

  it("right after another of the same key keeps both", async () => {
    await open();
    await selectKey(0);
    const answer = keyboard.delay((r) => !!r.settings?.writeSlot);

    await makeUnansweredSlotKey();
    await chooseUnanswered(() => outer(part("Hold")), UNLOCK);
    await run(answer);

    expect(edits()).toEqual([
      { slot: 0, tap: plain, hold: plain },
      { key: 0, binding: slotBinding(0) },
      { slot: 0, tap: plain, hold: action(UNLOCK) },
    ]);
    expect(outer(part("Hold")).value).toBe(String(UNLOCK));

    await undo();
    expect(keyboard.keyActions.get(0)).toEqual({ tap: plain, hold: plain });
    await undo();
    expect(keyOf(0)).toEqual(plain);
  });

  it.each([
    ["Mod-Tap", MOD_TAP_ID, KEY_PRESS_ID, LEFT_SHIFT],
    ["Layer-Tap", LAYER_TAP_ID, MOMENTARY_LAYER_ID, 0],
  ])(
    "uses a slot when the firmware has no %s",
    async (_name, missingId, holdId, holdParam) => {
      keyboard.behaviors.splice(
        keyboard.behaviors.findIndex(({ id }) => id === missingId),
        1
      );
      const hold = action(holdId, holdParam);
      setKey(0, slotBinding(1));
      keyboard.keyActions.set(1, { tap: key(A), hold });
      await open();
      await selectKey(0);

      await toggleShift("Tap");

      expect(edits()).toEqual([{ slot: 1, tap: key(0x02000000 | A), hold }]);
    }
  );

  it("to keys and layers is one request without a slot", async () => {
    setKey(0, key(A));
    await open();
    await selectKey(0);
    await chooseDual();

    await choosePart("Hold", MOMENTARY_LAYER_ID);
    await run(() =>
      fireEvent.change(part("Hold").getByDisplayValue("L0"), {
        target: { value: "1" },
      })
    );
    await toggleShift("Tap");

    expect(edits().at(-1)).toEqual({
      key: 0,
      binding: action(LAYER_TAP_ID, 1, 0x02000000 | A),
    });
    expect(keyboard.slotEdits()).toEqual([]);

    await undo();
    expect(keyOf(0)).toEqual(action(LAYER_TAP_ID, 1, A));
  });

  it("to anything else writes the slot, then the key", async () => {
    await open();
    await makeSlotKey(0);

    const expected = [
      { slot: 0, tap: plain, hold: plain },
      { key: 0, binding: slotBinding(0) },
    ];
    expect(edits()).toEqual(expected);

    keyboard.requests.length = 0;
    await undo();
    expect(edits()).toEqual([{ key: 0, binding: plain }]);

    keyboard.requests.length = 0;
    await redo();
    expect(edits()).toEqual(expected);
  });

  it("writes only the slot when the key has its own", async () => {
    setKey(0, slotBinding(1));
    keyboard.keyActions.set(1, inSlot(A));
    await open();
    await selectKey(0);

    await choosePart("Hold", UNLOCK);
    await undo();
    await redo();

    const changed = { slot: 1, tap: key(A), hold: action(UNLOCK) };
    expect(edits()).toEqual([changed, { slot: 1, ...inSlot(A) }, changed]);
  });

  it.each([
    ["key", () => setKey(3, slotBinding(1), 1)],
    [
      "combo that is off",
      () =>
        keyboard.combos.set(
          0,
          combo({ binding: slotBinding(1), enabled: false })
        ),
    ],
  ])("takes a new slot when another %s uses the same", async (_name, share) => {
    setKey(0, slotBinding(1));
    keyboard.keyActions.set(1, inSlot(A));
    share();
    await open();
    await selectKey(0);

    await choosePart("Hold", UNLOCK);

    expect(edits()).toEqual([
      { slot: 0, tap: key(A), hold: action(UNLOCK) },
      { key: 0, binding: slotBinding(0) },
    ]);
    expect(keyboard.keyActions.get(1)).toEqual(inSlot(A));
  });

  it("starts over from the keyboard's value when the tap or hold is refused", async () => {
    setKey(0, slotBinding(1));
    keyboard.keyActions.set(1, inSlot(A));
    await open();
    await selectKey(0);
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS;

    await choosePart("Hold", UNLOCK);

    expect(shown("The keyboard refused this tap or hold.")).toBe(true);
    expect(outer(part("Hold")).value).toBe(String(PLAIN));
    expect(history.canUndo).toBe(false);
  });

  it("warns when an unlock key becomes a tap", async () => {
    setKey(0, action(UNLOCK));
    await open();
    await selectKey(0);
    await chooseDual();
    await choosePart("Tap", UNLOCK);
    await choosePart("Hold", PLAIN);

    expect(shown("Last Studio unlock key")).toBe(true);
    expect(edits()).toEqual([]);

    await run(() => fireEvent.click(screen.getByText("Replace anyway")));
    expect(keyOf(0)).toEqual(slotBinding(0));
  });
});

describe("the slots of dual-function keys", () => {
  it("differ for two edits that are queued right after each other", async () => {
    await open();
    const answer = keyboard.delay((r) => !!r.settings?.writeSlot);
    const tap = async (doAction: () => void) => act(async () => doAction());

    for (const position of [0, 1]) {
      await tap(() =>
        fireEvent.click(
          screen
            .getByTestId("keys")
            .querySelectorAll<HTMLElement>("button.group")[position]
        )
      );
      const select = (find: () => HTMLElement, id: number) =>
        tap(() => fireEvent.change(find(), { target: { value: String(id) } }));
      await select(outer, KEY_ACTIONS_ID);
      await select(() => outer(part("Tap")), PLAIN);
      await select(() => outer(part("Hold")), PLAIN);
    }
    await run(answer);

    expect([keyOf(0), keyOf(1)]).toEqual([slotBinding(0), slotBinding(1)]);
  });

  it("stay reserved over a lock, so an undo brings back the same actions", async () => {
    setKey(0, slotBinding(0));
    keyboard.keyActions.set(0, inSlot(A));
    const { lockAndUnlock } = await open();
    await selectKey(0);
    await choose(outer(), PLAIN);

    await lockAndUnlock();
    await makeSlotKey(1);
    expect(keyOf(1)).toEqual(slotBinding(1));

    await undo();
    await undo();
    expect(keyOf(0)).toEqual(slotBinding(0));
    expect(keyboard.keyActions.get(0)).toEqual(inSlot(A));
  });

  it("refuse one more key when every one is in use, and keep the history", async () => {
    [0, 1, 2].forEach((i) => setKey(i, slotBinding(i)));
    await open();
    await selectKey(4);
    await choose(outer(), UNLOCK);

    await makeSlotKey(3);

    expect(shown(NO_ROOM_TEXT)).toBe(true);
    expect(keyOf(3)).toEqual(plain);
    expect(history.canUndo).toBe(true);
  });

  it("clear the history when only its steps use them, and still record the edit", async () => {
    [0, 1].forEach((i) => {
      setKey(i, slotBinding(i));
      keyboard.keyActions.set(i, inSlot(A));
    });
    await open();
    await makeSlotKey(2);
    await selectKey(0);
    await choose(outer(), UNLOCK);

    await makeSlotKey(3);

    expect(shown(HISTORY_CLEARED_TEXT)).toBe(true);
    expect(keyOf(3)).toEqual(slotBinding(0));

    await undo();
    expect(keyOf(3)).toEqual(plain);
    expect(keyOf(0)).toEqual(action(UNLOCK));
    expect(history.canUndo).toBe(false);
  });

  it("leave an empty history when the write after the clearing fails", async () => {
    setKey(0, slotBinding(0));
    [1, 2].forEach((i) => setKey(i, slotBinding(i)));
    await open();
    await selectKey(0);
    await choose(outer(), UNLOCK);
    await selectKey(3);
    await chooseDual();
    await choosePart("Tap", PLAIN);
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_GENERIC;

    await choosePart("Hold", PLAIN);

    expect(shown("The keyboard could not change the key. Try again.")).toBe(
      true
    );
    expect(keyOf(3)).toEqual(plain);
    expect(history).toMatchObject({ canUndo: false, canRedo: false });
  });

  it("are not given out without the combos, which can use them", async () => {
    keyboard.combos.set(0, combo({ binding: slotBinding(0) }));
    await openWithoutCombos();
    await makeSlotKey(0);

    expect(shown(COMBOS_UNREAD_TEXT)).toBe(true);
    expect(edits()).toEqual([]);
  });

  it("are not overwritten without the combos, which can share them", async () => {
    setKey(0, slotBinding(0));
    keyboard.keyActions.set(0, inSlot(A));
    keyboard.combos.set(0, combo({ binding: slotBinding(0), enabled: false }));
    await openWithoutCombos();
    await selectKey(0);

    await choosePart("Hold", UNLOCK);

    expect(shown(COMBOS_UNREAD_TEXT)).toBe(true);
    expect(edits()).toEqual([]);
    expect(keyboard.keyActions.get(0)).toEqual(inSlot(A));
  });

  it("are not given out while the combos are still read", async () => {
    await openWithoutCombos(new Promise(() => {}));
    await makeSlotKey(0);

    expect(shown(NOT_READ_YET_TEXT)).toBe(true);
    expect(edits()).toEqual([]);
  });

  it("are not given out while records are unreadable, but Mod-Tap still works", async () => {
    keyboard.info!.unreadableRecords = 1;
    setKey(1, key(A));
    await open();
    await makeSlotKey(0);

    expect(shown(UNREADABLE_TEXT)).toBe(true);
    expect(edits()).toEqual([]);

    await selectKey(1);
    await chooseDual();
    await choosePart("Hold", MOMENTARY_LAYER_ID);
    expect(keyOf(1)).toEqual(action(LAYER_TAP_ID, 0, A));
  });

  describe("without a tap and hold", () => {
    const fillKey = async () => {
      await selectKey(0);
      expect(shown("This key has no tap and hold yet.")).toBe(true);
      await choosePart("Tap", PLAIN);
      await choosePart("Hold", UNLOCK);
    };

    beforeEach(() => setKey(0, slotBinding(0)));

    it("are not written while they can stand for a damaged record", async () => {
      keyboard.info!.unreadableRecords = 1;
      await open();
      await fillKey();

      expect(shown(UNREADABLE_TEXT)).toBe(true);
      expect(edits()).toEqual([]);
      expect(keyOf(0)).toEqual(slotBinding(0));
    });

    it("are left alone otherwise too, and the key takes a new one", async () => {
      await open();
      await fillKey();

      expect(edits()).toEqual([
        { slot: 1, tap: plain, hold: action(UNLOCK) },
        { key: 0, binding: slotBinding(1) },
      ]);
    });
  });

  it("are stored again when an undo after a save brings the key back", async () => {
    setKey(0, slotBinding(0));
    keyboard.keyActions.set(0, inSlot(A));
    const { reload } = await open();
    const send = (request: object) =>
      run(() => keyboard.call(keyboard.conn, { keymap: request }));
    await selectKey(0);
    await choose(outer(), UNLOCK);
    await send({ saveChanges: true });
    expect(keyboard.unsaved).toBe(false);

    await undo();
    expect(keyboard.unsaved).toBe(true);
    await send({ saveChanges: true });

    // Load what is stored
    await send({ discardChanges: true });
    await reload();
    expect(keyOf(0)).toEqual(slotBinding(0));
    expect(keyboard.keyActions.get(0)).toEqual(inSlot(A));
  });
});

function combo(changes: Partial<Combo> = {}): Combo {
  return {
    keyPositions: [0, 1],
    binding: plain,
    layerMask: 0b1,
    windowMs: 30,
    idleMs: 0,
    releaseOnLastKey: false,
    enabled: true,
    ...changes,
  };
}

describe("a combo with a dual-function output", () => {
  const editor = () =>
    within(screen.getByRole("region", { name: /^(New c|C)ombo/ }));
  const selectCombo = () =>
    run(() =>
      fireEvent.click(
        within(screen.getByRole("list", { name: "Combos" })).getAllByRole(
          "button"
        )[0]
      )
    );
  const refuseCombos = () =>
    call_rpc.mockImplementation((conn, req) => {
      if (req.settings?.writeSlot?.combo) {
        keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_GENERIC;
      }

      return keyboard.call(conn, req);
    });
  const clickKey = (position: number) =>
    run(() =>
      fireEvent.click(
        within(screen.getByTestId("combos")).getByRole("button", {
          name: `Key ${position + 1}, Plain`,
        })
      )
    );

  it("writes the slot, then the combo, as one step", async () => {
    keyboard.combos.set(0, combo());
    await open();
    await selectCombo();
    await chooseDual(editor());
    expect(
      editor().getByText(
        "A dual-function output of a combo uses the global timing."
      )
    ).toBeTruthy();
    await choosePart("Tap", UNLOCK, editor());
    await choosePart("Hold", PLAIN, editor());

    const expected = [
      { slot: 0, tap: action(UNLOCK), hold: plain },
      { combo: 0, ...combo({ binding: slotBinding(0) }) },
    ];
    expect(edits()).toEqual(expected);

    await undo();
    expect(keyboard.combos.get(0)).toEqual(combo());
    expect(history.canUndo).toBe(false);

    keyboard.requests.length = 0;
    await redo();
    expect(edits()).toEqual(expected);
  });

  it("is a Mod-Tap or Layer-Tap without a slot when that is enough", async () => {
    keyboard.combos.set(0, combo({ binding: key(A) }));
    await open();
    await selectCombo();
    await chooseDual(editor());
    await choosePart("Hold", MOMENTARY_LAYER_ID, editor());

    expect(edits()).toEqual([
      { combo: 0, ...combo({ binding: action(LAYER_TAP_ID, 0, A) }) },
    ]);
  });

  it("writes only its own slot when the tap or hold changes", async () => {
    keyboard.combos.set(0, combo({ binding: slotBinding(2) }));
    keyboard.keyActions.set(2, inSlot(A));
    await open();
    await selectCombo();
    await choosePart("Hold", UNLOCK, editor());
    await undo();

    expect(edits()).toEqual([
      { slot: 2, tap: key(A), hold: action(UNLOCK) },
      { slot: 2, ...inSlot(A) },
    ]);
  });

  it("records nothing when the combo is refused after its slot was written", async () => {
    keyboard.combos.set(0, combo());
    await open();
    await selectCombo();
    await chooseDual(editor());
    await choosePart("Tap", UNLOCK, editor());
    refuseCombos();

    await choosePart("Hold", PLAIN, editor());

    expect(keyboard.keyActions.size).toBe(1);
    expect(keyboard.combos.get(0)).toEqual(combo());
    expect(keyboard.unsaved).toBe(false);
    expect(history.canUndo).toBe(false);
    expect(outer(editor()).value).toBe(String(PLAIN));
  });

  it("leaves the steps before a refused one as they were", async () => {
    keyboard.combos.set(0, combo());
    await open();
    await makeSlotKey(0);
    await selectCombo();
    await chooseDual(editor());
    await choosePart("Tap", UNLOCK, editor());
    refuseCombos();
    await choosePart("Hold", PLAIN, editor());
    expect(keyboard.keyActions.get(1)).toEqual({
      tap: action(UNLOCK),
      hold: plain,
    });

    await undo();
    expect(keyOf(0)).toEqual(plain);

    await redo();
    expect(keyOf(0)).toEqual(slotBinding(0));
    expect(keyboard.keyActions.get(0)).toEqual({ tap: plain, hold: plain });
  });

  it("is written as a draft only when the tap and hold are complete", async () => {
    await open();
    await run(() => fireEvent.click(screen.getByText("Add combo")));
    await choose(outer(editor()), PLAIN);
    await chooseDual(editor());
    await choosePart("Tap", UNLOCK, editor());
    await clickKey(0);
    await clickKey(1);
    expect(edits()).toEqual([]);
    expect(outer(part("Tap", editor())).value).toBe(String(UNLOCK));

    await choosePart("Hold", PLAIN, editor());

    expect(keyboard.combos.get(0)).toMatchObject({
      keyPositions: [0, 1],
      binding: slotBinding(0),
    });
    expect(keyboard.combos.get(0)).not.toHaveProperty("output");
    expect(keyboard.keyActions.get(0)).toEqual({
      tap: action(UNLOCK),
      hold: plain,
    });

    await undo();
    expect(keyboard.combos.size).toBe(0);
  });
});
