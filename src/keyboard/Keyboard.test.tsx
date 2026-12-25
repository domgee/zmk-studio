// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import { FakeKeyboard, PLAIN, UNLOCK } from "../test/fakeKeyboard";

const call_rpc = vi.hoisted(() => vi.fn());
vi.mock("../rpc/logging", () => ({ call_rpc }));

import { DeviceProvider } from "../device/DeviceContext";
import { NoticeList, NoticesProvider, useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { LAYER_REUSED_TEXT } from "../rpc/errors";
import { LockStateContext } from "../rpc/LockStateContext";
import { UndoRedo, UndoRedoContext, useUndoRedo } from "../undoRedo";
import Keyboard from "./Keyboard";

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
            <Keyboard />
          </DeviceProvider>
        </UndoRedoContext.Provider>
      </LockStateContext.Provider>
    </ConnectionContext.Provider>
  );
}

async function renderKeyboard(prepare?: (keyboard: FakeKeyboard) => void) {
  const keyboard = new FakeKeyboard();
  prepare?.(keyboard);
  call_rpc.mockImplementation(keyboard.call);

  await act(async () => {
    render(
      <NoticesProvider>
        <Harness connection={{ conn: keyboard.conn }} />
      </NoticesProvider>
    );
  });

  return keyboard;
}

async function run(action: () => unknown) {
  await act(async () => {
    action();
    await history.idle();
  });
}

const click = (label: string) =>
  run(() => fireEvent.click(screen.getByLabelText(label)));

const selectLayer = (name: string) =>
  run(() => fireEvent.click(screen.getByRole("option", { name })));

const setFirstKey = async (behaviorId: number) => {
  await run(() => fireEvent.click(screen.getAllByText("Plain")[0]));
  await run(() =>
    fireEvent.change(screen.getByRole("combobox", { name: "Behavior" }), {
      target: { value: String(behaviorId) },
    })
  );
};

const layerNames = () =>
  screen
    .getAllByRole("option")
    .map((o) => o.textContent)
    .filter((name) => name?.startsWith("L"));

describe("layer undo", () => {
  beforeEach(() => {
    call_rpc.mockReset();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("restores a removed layer after another one was added and undone", async () => {
    const keyboard = await renderKeyboard();
    await selectLayer("L1");

    await click("Remove layer");
    expect(layerNames()).toEqual(["L0"]);

    keyboard.nextLayerId = 5;
    await click("Add layer");
    expect(layerNames()).toEqual(["L0", "L5"]);

    await run(() => history.undo());
    await run(() => history.undo());

    expect(keyboard.order).toEqual([0, 1]);
    expect(layerNames()).toEqual(["L0", "L1"]);
    expect(screen.queryByText(LAYER_REUSED_TEXT)).toBeNull();
  });

  it("clears the history when a new layer takes the id of a removed one", async () => {
    const keyboard = await renderKeyboard();
    await selectLayer("L1");
    await click("Remove layer");

    keyboard.nextLayerId = 1;
    await click("Add layer");

    expect(history).toMatchObject({ canUndo: false, canRedo: false });
    expect(screen.getByText(LAYER_REUSED_TEXT)).toBeTruthy();
    expect(layerNames()).toEqual(["L0", "L1"]);
  });

  it("redoes an added layer with its id, so the edits on it hit the same layer", async () => {
    const keyboard = await renderKeyboard();
    keyboard.nextLayerId = 5;
    await click("Add layer");
    await setFirstKey(UNLOCK);
    await run(() => history.undo());
    await run(() => history.undo());
    keyboard.requests.length = 0;

    // A new add would get this id
    keyboard.nextLayerId = 3;
    await run(() => history.redo());
    await run(() => history.redo());

    expect(keyboard.edits()).toEqual([
      { restoreLayer: { layerId: 5, atIndex: 2 } },
      {
        setLayerBinding: {
          layerId: 5,
          keyPosition: 0,
          binding: { behaviorId: UNLOCK, param1: 0, param2: 0 },
        },
      },
    ]);
    expect(keyboard.order).toEqual([0, 1, 5]);
    expect(keyboard.stored[3].bindings[0].behaviorId).toBe(PLAIN);
  });
});

describe("the last unlock key", () => {
  it("is kept on cancel and replaced on confirm", async () => {
    const keyboard = await renderKeyboard((k) => {
      k.stored[0].bindings[0].behaviorId = UNLOCK;
    });
    const replace = async () => {
      await run(() => fireEvent.click(screen.getByText("Unlock")));
      await run(() =>
        fireEvent.change(screen.getByRole("combobox", { name: "Behavior" }), {
          target: { value: String(PLAIN) },
        })
      );
    };

    await replace();
    expect(screen.getByText("Last Studio unlock key")).toBeTruthy();
    await run(() => fireEvent.click(screen.getByText("Cancel")));

    expect(keyboard.edits()).toEqual([]);
    expect(
      screen.getByRole<HTMLSelectElement>("combobox", { name: "Behavior" }).value
    ).toBe(String(UNLOCK));

    await replace();
    await run(() => fireEvent.click(screen.getByText("Replace anyway")));

    expect(keyboard.stored[0].bindings[0].behaviorId).toBe(PLAIN);
    expect(screen.queryByText("Last Studio unlock key")).toBeNull();
  });
});
