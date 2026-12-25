// @vitest-environment jsdom
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import {
  ClearSlotResponse,
  ReadSlotsStatus,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  FakeKeyboard,
  infoWithCombos,
  KEY_PRESS,
  LAYER_TAP,
  PLAIN,
  UNLOCK,
} from "../test/fakeKeyboard";

const call_rpc = vi.hoisted(() => vi.fn());
vi.mock("../rpc/logging", () => ({ call_rpc }));

import { DeviceProvider } from "../device/DeviceContext";
import Keyboard from "../keyboard/Keyboard";
import { NoticeList, NoticesProvider, useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { LockStateContext } from "../rpc/LockStateContext";
import { UndoRedo, UndoRedoContext, useUndoRedo } from "../undoRedo";
import { CombosSection } from "./CombosSection";
import type { Combo } from "./model";

const SLOTS = 3;

const combo = (changes: Partial<Combo> = {}): Combo => ({
  keyPositions: [0, 1],
  binding: { behaviorId: PLAIN, param1: 0, param2: 0 },
  layerMask: 0b1,
  windowMs: 30,
  idleMs: 0,
  releaseOnLastKey: false,
  enabled: true,
  ...changes,
});

let keyboard: FakeKeyboard;
let history: UndoRedo;

function Harness({ connection }: { connection: { conn: any } }) {
  history = useUndoRedo(useNotices().report);
  const [shown, setShown] = useState(true);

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
            <div data-testid="combos">
              <button onClick={() => setShown(!shown)}>
                {shown ? "Hide combos" : "Show combos"}
              </button>
              {shown && <CombosSection />}
            </div>
          </DeviceProvider>
        </UndoRedoContext.Provider>
      </LockStateContext.Provider>
    </ConnectionContext.Provider>
  );
}

async function renderSection(stored: Record<number, Combo> = {}) {
  keyboard.combos = new Map(
    Object.entries(stored).map(([slot, c]) => [Number(slot), c])
  );
  call_rpc.mockImplementation(keyboard.call);

  await act(async () => {
    render(
      <NoticesProvider>
        <Harness connection={{ conn: keyboard.conn }} />
      </NoticesProvider>
    );
    await new Promise((r) => setTimeout(r, 10));
  });
}

async function run(action: () => unknown) {
  await act(async () => {
    action();
    await history.idle();
  });
}

const keys = () => within(screen.getByTestId("keys"));
const section = () => within(screen.getByTestId("combos"));
const editor = () => within(screen.getByRole("region", { name: /^(New c|C)ombo/ }));

const addCombo = () => run(() => fireEvent.click(screen.getByText("Add combo")));
const rows = () =>
  within(screen.getByRole("list", { name: "Combos" })).queryAllByRole("button");
const selectRow = (index: number) => run(() => fireEvent.click(rows()[index]));

const keyButton = (position: number) =>
  section().getByRole("button", { name: `Key ${position + 1}, Plain` });
const clickKey = (position: number) =>
  run(() => fireEvent.click(keyButton(position)));
const selectedKeys = () =>
  [0, 1, 2, 3, 4].filter(
    (i) => keyButton(i).getAttribute("aria-pressed") === "true"
  );

// Act without waiting for the answers of the keyboard
const tap = (find: () => HTMLElement) =>
  act(async () => {
    fireEvent.click(find());
  });

const pickOutput = (behaviorId: number) =>
  run(() =>
    fireEvent.change(editor().getByRole("combobox", { name: "Behavior" }), {
      target: { value: String(behaviorId) },
    })
  );
const toggle = (label: string) =>
  run(() => fireEvent.click(editor().getByLabelText(label)));
const enterNumber = (label: RegExp, value: string) =>
  run(() => {
    const field = editor().getByLabelText(label);
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  });

const writes = () => keyboard.comboEdits().map((r) => r.writeSlot?.combo);

beforeEach(() => {
  call_rpc.mockReset();
  vi.spyOn(console, "error").mockImplementation(() => {});
  keyboard = new FakeKeyboard();
  keyboard.info = infoWithCombos(SLOTS);
  // Use ids that differ from the places of the layers
  keyboard.order = [0, 5];
});

describe("a new combo", () => {
  it("is written to the lowest free slot once it has keys and an output", async () => {
    await renderSection({ 0: combo(), 2: combo({ keyPositions: [1, 2] }) });
    await run(() => fireEvent.click(keys().getByRole("option", { name: "L5" })));

    await addCombo();
    await clickKey(2);
    await clickKey(0);
    expect(keyboard.comboEdits()).toEqual([]);
    expect(section().getByText("Combos, 2 of 3")).toBeTruthy();
    expect(section().getByText("Keys of layer L5")).toBeTruthy();

    await pickOutput(PLAIN);

    expect(keyboard.comboEdits()).toEqual([
      {
        writeSlot: {
          feature: 2,
          slot: 1,
          combo: {
            keyPositions: [0, 2],
            binding: { behaviorId: PLAIN, param1: 0, param2: 0 },
            layerMask: 1 << 5,
            windowMs: 50,
            idleMs: 100,
            releaseOnLastKey: false,
            enabled: true,
          },
        },
      },
    ]);
    expect(section().getByText("Combos, 3 of 3")).toBeTruthy();
    expect(
      screen.getByText("Add combo").closest("button")!.disabled
    ).toBe(true);

    await run(() => history.undo());
    expect(keyboard.combos.has(1)).toBe(false);
    expect(section().getByText("Select a combo or add one.")).toBeTruthy();

    await run(() => history.redo());
    expect(keyboard.combos.get(1)?.keyPositions).toEqual([0, 2]);
  });

  it("is not written with an output that was changed to an incomplete one", async () => {
    await renderSection();
    await addCombo();

    await pickOutput(PLAIN);
    await pickOutput(KEY_PRESS);
    await clickKey(0);
    await clickKey(1);

    expect(keyboard.comboEdits()).toEqual([]);
  });

  it("keeps the keys that are clicked before the first write is answered", async () => {
    await renderSection();
    await addCombo();
    await pickOutput(PLAIN);
    await clickKey(0);
    const answer = keyboard.delay((r) => !!r.settings?.writeSlot);

    await act(async () => {
      fireEvent.click(keyButton(1));
    });
    await act(async () => {
      fireEvent.click(keyButton(2));
    });
    expect(selectedKeys()).toEqual([0, 1, 2]);
    await run(answer);

    expect(writes().map((c) => c?.keyPositions)).toEqual([
      [0, 1],
      [0, 1, 2],
    ]);
    expect(selectedKeys()).toEqual([0, 1, 2]);
  });

  it("stays a draft when the keyboard refuses it, and is dropped when another combo is selected", async () => {
    await renderSection({ 0: combo() });
    await addCombo();
    await pickOutput(PLAIN);
    await clickKey(1);
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_INVALID_KEYS;
    await clickKey(2);

    expect(
      screen.getByText("The keyboard refused the keys of the combo.")
    ).toBeTruthy();
    expect(selectedKeys()).toEqual([1, 2]);
    expect(rows()).toHaveLength(2);
    expect(editor().getByText("New combo")).toBeTruthy();

    await selectRow(0);
    expect(rows()).toHaveLength(1);
    expect(history.canUndo).toBe(false);
  });
});

describe("a new combo whose first write is unanswered", () => {
  const isWrite = (r: { settings?: { writeSlot?: unknown } }) =>
    !!r.settings?.writeSlot;

  async function createWithDelay() {
    await addCombo();
    await pickOutput(PLAIN);
    await clickKey(0);
    const answer = keyboard.delay(isWrite);
    await tap(() => keyButton(1));
    return answer;
  }

  it("keeps its slot, so the next one gets another", async () => {
    await renderSection();
    const answer = await createWithDelay();

    await tap(() => screen.getByText("Add combo"));
    await act(async () => {
      fireEvent.change(editor().getByRole("combobox", { name: "Behavior" }), {
        target: { value: String(UNLOCK) },
      });
    });
    await tap(() => keyButton(2));
    await tap(() => keyButton(3));
    await run(answer);

    expect(keyboard.combos.get(0)?.keyPositions).toEqual([0, 1]);
    expect(keyboard.combos.get(1)).toMatchObject({
      keyPositions: [2, 3],
      binding: { behaviorId: UNLOCK },
    });
  });

  it("keeps its slot when the section is left and opened again", async () => {
    await renderSection();
    const answer = await createWithDelay();

    await tap(() => screen.getByText("Hide combos"));
    await tap(() => screen.getByText("Show combos"));
    expect(rows()).toHaveLength(1);
    await run(answer);

    expect(rows()).toHaveLength(1);
  });

  it("takes edits of other fields while a key is missing", async () => {
    await renderSection();
    const answer = await createWithDelay();

    await tap(() => keyButton(0));
    await tap(() => editor().getByLabelText("On"));
    await run(answer);

    expect(keyboard.combos.get(0)).toMatchObject({
      keyPositions: [0, 1],
      enabled: false,
    });
    expect(selectedKeys()).toEqual([1]);
    expect(
      editor().getByRole<HTMLInputElement>("switch").checked
    ).toBe(false);
  });

  it("goes back to a draft with the later edits when it is refused", async () => {
    await renderSection();
    const answer = await createWithDelay();
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_GENERIC;

    await tap(() => editor().getByLabelText("On"));
    await run(answer);

    expect(keyboard.combos.size).toBe(0);
    expect(keyboard.comboEdits()).toHaveLength(1);
    expect(editor().getByText("New combo")).toBeTruthy();
    expect(
      editor().getByRole<HTMLInputElement>("switch").checked
    ).toBe(false);

    await clickKey(2);
    expect(keyboard.combos.get(0)).toMatchObject({
      keyPositions: [0, 1, 2],
      enabled: false,
    });
  });

  it("can be redone with its later edits after a refused redo", async () => {
    await renderSection();
    const answer = await createWithDelay();
    await tap(() => editor().getByLabelText("On"));
    await run(answer);
    await run(() => history.undo());
    await run(() => history.undo());
    expect(keyboard.combos.size).toBe(0);

    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_GENERIC;
    await run(() => history.redo());
    expect(keyboard.combos.size).toBe(0);

    await run(() => history.redo());
    await run(() => history.redo());

    expect(keyboard.combos.get(0)).toMatchObject({
      keyPositions: [0, 1],
      enabled: false,
    });
    expect(history.canRedo).toBe(false);
  });

  it("keeps too few keys in the draft when it is refused", async () => {
    await renderSection();
    const answer = await createWithDelay();
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_GENERIC;

    await tap(() => keyButton(0));
    await run(answer);

    expect(editor().getByText("New combo")).toBeTruthy();
    expect(selectedKeys()).toEqual([1]);
  });
});

describe("a draft", () => {
  it("moves on when undo fills its slot", async () => {
    await renderSection({ 0: combo() });
    await selectRow(0);
    await run(() => fireEvent.click(editor().getByText("Delete combo")));
    await addCombo();
    await pickOutput(UNLOCK);
    await clickKey(2);

    await run(() => history.undo());
    expect(selectedKeys()).toEqual([2]);
    await clickKey(3);

    expect(keyboard.combos.get(0)).toEqual(combo());
    expect(keyboard.combos.get(1)).toMatchObject({
      keyPositions: [2, 3],
      binding: { behaviorId: UNLOCK },
    });
  });

  it("does not touch a combo whose deletion is refused after it took the slot", async () => {
    await renderSection({ 0: combo() });
    await selectRow(0);
    keyboard.clearStatus = ClearSlotResponse.CLEAR_ERR_GENERIC;
    const answer = keyboard.delay((r) => !!r.settings?.clearSlot);
    await tap(() => editor().getByText("Delete combo"));

    await tap(() => screen.getByText("Add combo"));
    await act(async () => {
      fireEvent.change(editor().getByRole("combobox", { name: "Behavior" }), {
        target: { value: String(UNLOCK) },
      });
    });
    await tap(() => keyButton(2));
    await tap(() => keyButton(3));
    await tap(() => editor().getByLabelText("On"));
    await run(answer);

    expect(writes().filter(Boolean)).toEqual([]);
    expect(keyboard.combos.get(0)).toEqual(combo());
    expect(screen.getByText(/The place of the new combo was taken/)).toBeTruthy();

    await clickKey(4);
    expect(keyboard.combos.get(1)).toMatchObject({
      keyPositions: [2, 3, 4],
      enabled: false,
    });
  });

  it("is not replaced by another one", async () => {
    await renderSection();
    await addCombo();
    await clickKey(0);

    const add = screen.getByText<HTMLButtonElement>("Add combo");
    expect(add.disabled).toBe(true);
    await run(() => fireEvent.click(add));
    expect(selectedKeys()).toEqual([0]);

    await run(() => fireEvent.click(editor().getByText("Delete combo")));
    expect(add.disabled).toBe(false);
    expect(keyboard.comboEdits()).toEqual([]);
  });
});

describe("the combos after a layer is added", () => {
  const isRead = (r: { settings?: { readSlots?: unknown } }) =>
    !!r.settings?.readSlots;
  const addLayer = () => tap(() => keys().getByLabelText("Add layer"));

  it("cannot be edited until they are read again", async () => {
    await renderSection({ 0: combo({ layerMask: 0b1001 }) });
    await selectRow(0);
    keyboard.nextLayerId = 3;
    const answer = keyboard.delay(isRead);

    await addLayer();
    expect(keys().getByRole("option", { name: "L3" })).toBeTruthy();
    expect(screen.queryByRole("region", { name: /ombo/ })).toBeNull();

    await run(answer);
    await selectRow(0);
    await toggle("L5");
    expect(keyboard.combos.get(0)?.layerMask).toBe(0b100001);
  });

  it("get only the bit of a layer that was changed before the answer", async () => {
    await renderSection({ 0: combo({ layerMask: 0b1001 }) });
    await selectRow(0);
    keyboard.nextLayerId = 3;
    const answer = keyboard.delay((r) => !!r.keymap?.addLayer);

    await addLayer();
    await tap(() => editor().getByLabelText("L5"));
    await run(answer);

    expect(keyboard.combos.get(0)?.layerMask).toBe(0b100001);
  });

  it("keep a new combo that was started before the answers", async () => {
    await renderSection();
    keyboard.nextLayerId = 3;
    const answerAdd = keyboard.delay((r) => !!r.keymap?.addLayer);
    const answerRead = keyboard.delay(isRead);

    await addLayer();
    await tap(() => screen.getByText("Add combo"));
    await tap(() => keyButton(1));
    await act(async () => {
      answerAdd();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(screen.queryByRole("region", { name: /ombo/ })).toBeNull();
    await run(answerRead);

    expect(editor().getByLabelText("L3")).toBeTruthy();
    expect(selectedKeys()).toEqual([1]);

    await clickKey(2);
    await pickOutput(PLAIN);
    expect(keyboard.combos.get(0)?.keyPositions).toEqual([1, 2]);
  });

  it("can be read again after a failed read", async () => {
    await renderSection({ 0: combo() });
    keyboard.readStatus = ReadSlotsStatus.READ_ERR_INVALID_RANGE;

    await run(() => fireEvent.click(keys().getByLabelText("Add layer")));
    expect(screen.queryByRole("list", { name: "Combos" })).toBeNull();

    await run(() => fireEvent.click(section().getByText("Read again")));
    await run(() => {});
    expect(rows()).toHaveLength(1);
  });
});

describe("an edit", () => {
  it("is one request, with the old combo as its undo", async () => {
    await renderSection({ 0: combo() });
    await selectRow(0);

    const steps: [() => Promise<void>, Partial<Combo>][] = [
      [() => clickKey(2), { keyPositions: [0, 1, 2] }],
      [
        () => pickOutput(UNLOCK),
        { binding: { behaviorId: UNLOCK, param1: 0, param2: 0 } },
      ],
      [() => toggle("L5"), { layerMask: 0b100001 }],
      [() => enterNumber(/Press all keys within/, "80"), { windowMs: 80 }],
      [() => toggle("Only after a pause in typing"), { idleMs: 100 }],
      [() => enterNumber(/^Pause/, "250"), { idleMs: 250 }],
      [() => toggle("When the last key is released"), { releaseOnLastKey: true }],
      [() => toggle("On"), { enabled: false }],
    ];

    let expected = combo();
    const states = [expected];
    for (const [step, changes] of steps) {
      keyboard.requests.length = 0;
      await step();

      expected = { ...expected, ...changes };
      states.push(expected);
      expect(writes()).toEqual([expected]);
    }

    for (const state of states.reverse().slice(1)) {
      await run(() => history.undo());
      expect(keyboard.combos.get(0)).toEqual(state);
    }
    expect(history.canUndo).toBe(false);
  });

  it("chooses all layers or none", async () => {
    await renderSection({ 0: combo() });
    await selectRow(0);

    await run(() => fireEvent.click(editor().getByText("All")));
    await run(() => fireEvent.click(editor().getByText("None")));

    expect(writes().map((c) => c?.layerMask)).toEqual([0b100001, 0]);
    expect(editor().getByText(/is on no layer/)).toBeTruthy();
  });

  it("clamps numbers to the limits of the keyboard and ignores an empty field", async () => {
    await renderSection({ 0: combo() });
    await selectRow(0);

    await enterNumber(/Press all keys within/, "9999");
    await enterNumber(/Press all keys within/, "1");
    await enterNumber(/Press all keys within/, "");

    expect(writes().map((c) => c?.windowMs)).toEqual([400, 5]);
  });

  it("is not sent below two keys, but later edits of other fields are", async () => {
    await renderSection({ 0: combo() });
    await selectRow(0);

    await clickKey(0);
    expect(keyboard.comboEdits()).toEqual([]);
    expect(editor().getByText(/still uses the last valid keys/)).toBeTruthy();

    await toggle("On");
    expect(writes()).toEqual([combo({ enabled: false })]);
    expect(selectedKeys()).toEqual([1]);

    await clickKey(2);
    expect(writes()[1]).toEqual(combo({ enabled: false, keyPositions: [1, 2] }));
  });

  it("shows a notice and the keyboard's value when it is refused", async () => {
    await renderSection({ 0: combo() });
    await selectRow(0);
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR;

    await pickOutput(UNLOCK);

    expect(
      screen.getByText("The keyboard does not have the output of the combo.")
    ).toBeTruthy();
    expect(
      editor().getByRole<HTMLSelectElement>("combobox", { name: "Behavior" })
        .value
    ).toBe(String(PLAIN));
    expect(history.canUndo).toBe(false);
  });

  it("drops keys that were not sent when undo changes the combo", async () => {
    await renderSection({ 0: combo() });
    await selectRow(0);
    await clickKey(2);
    await clickKey(0);
    await clickKey(1);
    expect(selectedKeys()).toEqual([2]);

    await run(() => history.undo());

    expect(selectedKeys()).toEqual([0, 1, 2]);

    // Redo brings back the keys they were picked from
    await run(() => history.undo());
    await run(() => history.redo());
    await run(() => history.redo());
    expect(selectedKeys()).toEqual([1, 2]);
  });

  it("of the key needs a new layer first when the output has a removed one", async () => {
    keyboard.behaviors.push(LAYER_TAP);
    const binding = { behaviorId: LAYER_TAP.id, param1: 3, param2: 0x70004 };
    await renderSection({ 0: combo({ binding }) });
    await selectRow(0);
    const tapKey = () => editor().getByRole<HTMLInputElement>("combobox", { name: /^Key/ });
    expect(tapKey().disabled).toBe(true);

    await run(() =>
      fireEvent.change(editor().getByDisplayValue("Removed layer 3"), {
        target: { value: "5" },
      })
    );

    expect(writes()).toEqual([combo({ binding: { ...binding, param1: 5 } })]);
    expect(tapKey().disabled).toBe(false);
  });
});

describe("a combo on the keyboard", () => {
  it("is deleted, and comes back with undo", async () => {
    await renderSection({ 1: combo() });
    await selectRow(0);

    await run(() => fireEvent.click(editor().getByText("Delete combo")));
    expect(keyboard.comboEdits()).toEqual([
      { clearSlot: { feature: 2, slot: 1 } },
    ]);
    expect(rows()).toHaveLength(0);

    await run(() => history.undo());
    expect(keyboard.combos.get(1)).toEqual(combo());
  });

  it("cannot be edited while its deletion runs", async () => {
    await renderSection({ 1: combo() });
    await selectRow(0);
    const answer = keyboard.delay((r) => !!r.settings?.clearSlot);

    await tap(() => editor().getByText("Delete combo"));
    expect(rows()).toHaveLength(0);
    await run(answer);

    expect(keyboard.combos.size).toBe(0);
  });

  it("takes no edit when the undo of its deletion is refused", async () => {
    await renderSection({ 0: combo() });
    await selectRow(0);
    await run(() => fireEvent.click(editor().getByText("Delete combo")));
    keyboard.writeStatus = WriteSlotResponse.WRITE_ERR_GENERIC;
    const answer = keyboard.delay((r) => !!r.settings?.writeSlot);
    keyboard.requests.length = 0;

    await act(async () => {
      history.undo();
    });
    await tap(() => rows()[0]);
    await tap(() => editor().getByLabelText("On"));
    await run(answer);

    expect(keyboard.comboEdits()).toHaveLength(1);
    expect(keyboard.combos.size).toBe(0);
    expect(
      screen.getByText("The combo is not on the keyboard anymore.")
    ).toBeTruthy();
  });

  it("comes back when its deletion is refused", async () => {
    await renderSection({ 1: combo() });
    await selectRow(0);
    keyboard.clearStatus = ClearSlotResponse.CLEAR_ERR_GENERIC;

    await run(() => fireEvent.click(editor().getByText("Delete combo")));

    expect(rows()).toHaveLength(1);
    expect(screen.getByText(/could not delete the combo/)).toBeTruthy();
    expect(history.canUndo).toBe(false);
  });

  it("gets back an output the firmware lacks with undo, after a deletion and after a change", async () => {
    const old = combo({ binding: { behaviorId: 0x1234, param1: 5, param2: 6 } });
    await renderSection({ 0: old });
    await selectRow(0);
    await run(() => fireEvent.click(editor().getByText("Delete combo")));
    await run(() => history.undo());
    expect(keyboard.combos.get(0)).toEqual(old);

    await selectRow(0);
    await pickOutput(PLAIN);
    expect(keyboard.combos.get(0)?.binding?.behaviorId).toBe(PLAIN);
    await run(() => history.undo());

    expect(keyboard.combos.get(0)).toEqual(old);
    expect(history.canUndo).toBe(false);
  });

  it("names its keys in the list for a screen reader", async () => {
    await renderSection({ 0: combo({ keyPositions: [1, 4] }) });

    expect(within(rows()[0]).getByText("Keys 2, 5")).toBeTruthy();
  });

  it("refuses more keys than the keyboard allows", async () => {
    await renderSection({ 0: combo({ keyPositions: [0, 1, 2] }) });
    await selectRow(0);

    await clickKey(3);

    expect(keyboard.comboEdits()).toEqual([]);
    expect(section().getByText("3 of 3 keys")).toBeTruthy();
  });

  it("can change while the firmware lacks its output", async () => {
    const binding = { behaviorId: 0x1234, param1: 5, param2: 6 };
    await renderSection({ 0: combo({ binding }) });
    await selectRow(0);
    expect(editor().getByText(/behavior 0x1234/)).toBeTruthy();
    expect(
      editor().getByRole<HTMLSelectElement>("combobox", { name: "Behavior" })
        .selectedOptions[0].textContent
    ).toBe("Unknown");

    await toggle("On");

    expect(writes()).toEqual([combo({ binding, enabled: false })]);
  });

  it("shows a removed layer, which can be taken out", async () => {
    await renderSection({ 0: combo({ layerMask: 0b1001 }) });
    await selectRow(0);

    await toggle("Removed layer 3");

    expect(writes()).toEqual([combo({ layerMask: 0b1 })]);
    expect(editor().queryByLabelText("Removed layer 3")).toBeNull();
  });

  it("loses the bit of a layer id that a new layer reuses", async () => {
    await renderSection({ 0: combo({ layerMask: 0b1001 }) });
    await selectRow(0);

    keyboard.nextLayerId = 3;
    await run(() => fireEvent.click(keys().getByLabelText("Add layer")));

    await selectRow(0);
    expect(
      editor().getByRole<HTMLInputElement>("checkbox", { name: "L3" }).checked
    ).toBe(false);
  });
});
