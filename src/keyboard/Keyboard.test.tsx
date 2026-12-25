// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { FakeKeyboard, LAYER_TAP, PLAIN, UNLOCK } from "../test/fakeKeyboard";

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

describe("a key with a removed layer", () => {
  it("shows the layer by its id and needs a new one before its tap key can change", async () => {
    const binding = { behaviorId: LAYER_TAP.id, param1: 7, param2: 0x70004 };
    const keyboard = await renderKeyboard((k) => {
      k.behaviors.push(LAYER_TAP);
      k.stored[0].bindings[0] = binding;
    });
    await run(() => fireEvent.click(screen.getByText("Layer-Tap")));
    const tapKey = () =>
      screen.getByRole<HTMLInputElement>("combobox", { name: /^Key/ });
    const shift = () =>
      screen.getByRole<HTMLInputElement>("checkbox", { name: "L Shift" });
    expect([tapKey().disabled, shift().disabled]).toEqual([true, true]);

    await run(() =>
      fireEvent.change(screen.getByDisplayValue("Removed layer 7"), {
        target: { value: "1" },
      })
    );
    expect(keyboard.stored[0].bindings[0]).toEqual({ ...binding, param1: 1 });
    expect([tapKey().disabled, shift().disabled]).toEqual([false, false]);
  });
});

describe("rapid edits", () => {
  const selectBehavior = (behaviorId: number) =>
    fireEvent.change(screen.getByRole("combobox", { name: "Behavior" }), {
      target: { value: String(behaviorId) },
    });

  it("warn before the second of two unlock keys goes, while the first change is unanswered", async () => {
    const keyboard = await renderKeyboard((k) => {
      k.stored[0].bindings[0].behaviorId = UNLOCK;
      k.stored[0].bindings[1].behaviorId = UNLOCK;
    });
    const answer = keyboard.delay((r) => !!r.keymap?.setLayerBinding);

    await act(async () => {
      fireEvent.click(screen.getAllByText("Unlock")[0]);
    });
    await act(async () => selectBehavior(PLAIN));
    await act(async () => {
      fireEvent.click(screen.getAllByText("Unlock")[1]);
    });
    await act(async () => selectBehavior(PLAIN));
    expect(keyboard.edits()).toEqual([]);

    await run(answer);

    expect(screen.getByText("Last Studio unlock key")).toBeTruthy();
    expect(
      keyboard.stored[0].bindings.slice(0, 2).map((b) => b.behaviorId)
    ).toEqual([PLAIN, UNLOCK]);

    // The queue is free while the dialog waits
    await run(() => history.undo());
    expect(keyboard.stored[0].bindings[0].behaviorId).toBe(UNLOCK);
  });

  it("undo to the layout that was active when they ran", async () => {
    const keyboard = await renderKeyboard((k) => {
      k.layoutCount = 3;
    });
    const answer = keyboard.delay(
      (r) => r.keymap?.setActivePhysicalLayout !== undefined
    );
    const pick = async (name: string) => {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: /Layout/ }));
      });
      await act(async () => {
        fireEvent.click(screen.getByRole("option", { name }));
      });
    };

    await pick("Layout 1");
    await pick("Layout 2");
    await run(answer);
    expect(keyboard.activeLayout).toBe(2);

    await run(() => history.undo());
    expect(keyboard.activeLayout).toBe(1);
    await run(() => history.undo());
    expect(keyboard.activeLayout).toBe(0);
  });
});

describe("undo of the first name of a layer", () => {
  const rename = async (name: string) => {
    await run(() =>
      fireEvent.click(document.querySelector(".lucide-pencil")!)
    );
    await run(() =>
      fireEvent.change(screen.getByRole("textbox"), { target: { value: name } })
    );
    await run(() => fireEvent.click(screen.getByText("Save")));
  };

  it("clears the name when the firmware can", async () => {
    const keyboard = await renderKeyboard((k) => {
      k.info = Info.fromPartial({});
      k.stored[0].name = "";
    });
    await rename("Base");
    expect(keyboard.stored[0].name).toBe("Base");

    await run(() => history.undo());

    expect(keyboard.stored[0].name).toBe("");
    expect(history).toMatchObject({ canUndo: false, canRedo: true });
  });

  it("fails and keeps the name on a stock firmware, which ignores it", async () => {
    await renderKeyboard((k) => {
      k.stored[0].name = "";
    });
    await rename("Base");

    await run(() => history.undo());

    expect(screen.getByRole("option", { name: "Base" })).toBeTruthy();
    expect(screen.getByText(/The layer keeps the name "Base"/)).toBeTruthy();
    expect(history).toMatchObject({ canUndo: true, canRedo: false });
  });
});
