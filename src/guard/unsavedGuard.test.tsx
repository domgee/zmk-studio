// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ErrorConditions,
  MetaError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";

const call_rpc = vi.hoisted(() => vi.fn());
vi.mock("../rpc/logging", () => ({ call_rpc }));

import { ConnectionClosedError, UserError } from "../rpc/errors";
import { readUnsavedChanges } from "./readUnsavedChanges";
import { UnsavedChangesDialog } from "./UnsavedChangesDialog";
import { createUnsavedGuard, type GuardAction } from "./unsavedGuard";

const actions: GuardAction[] = [
  { kind: "close" },
  { kind: "quit" },
  { kind: "disconnect" },
  { kind: "restart", half: 0 },
  { kind: "restart", half: 1 },
];

function setUp({ unsaved = true } = {}) {
  const log: string[] = [];
  const step = (name: string) =>
    vi.fn(async () => {
      log.push(name);
    });
  const deps = {
    idle: step("idle"),
    hasUnsavedChanges: vi.fn(async () => {
      log.push("ask");
      return unsaved;
    }),
    save: step("save"),
    discard: step("discard"),
    proceed: vi.fn((action: GuardAction) => {
      log.push(`proceed ${action.kind}`);
    }),
    report: vi.fn(),
  };

  return { log, deps, guard: createUnsavedGuard(deps) };
}

describe.each(actions)("the guard on $kind $half", (action) => {
  it("goes on at once without unsaved changes", async () => {
    const { guard, log } = setUp({ unsaved: false });

    await guard.request(action);

    expect(log).toEqual(["idle", "ask", `proceed ${action.kind}`]);
    expect(guard.getState()).toEqual({ phase: "idle" });
  });

  it("saves or discards before it goes on", async () => {
    for (const choice of ["save", "discard"] as const) {
      const { guard, log, deps } = setUp();

      await guard.request(action);
      expect(guard.getState()).toEqual({ phase: "asking", action });
      expect(deps.proceed).not.toHaveBeenCalled();

      await guard.choose(choice);
      expect(log).toEqual(["idle", "ask", choice, `proceed ${action.kind}`]);
      expect(deps.proceed).toHaveBeenCalledWith(action);
      expect(guard.getState()).toEqual({ phase: "idle" });
    }
  });

  it("stays open with the error when save or discard fails", async () => {
    for (const choice of ["save", "discard"] as const) {
      const { guard, deps } = setUp();
      deps[choice].mockRejectedValueOnce(new UserError("No room"));

      await guard.request(action);
      await guard.choose(choice);

      expect(guard.getState()).toEqual({
        phase: "asking",
        action,
        error: "No room",
      });
      expect(deps.proceed).not.toHaveBeenCalled();
    }
  });

  it("stays on cancel, without a request", async () => {
    const { guard, log } = setUp();

    await guard.request(action);
    await guard.choose("cancel");

    expect(log).toEqual(["idle", "ask"]);
    expect(guard.getState()).toEqual({ phase: "idle" });
  });

  it("goes on without a request when the changes are left on the keyboard", async () => {
    const { guard, log } = setUp();

    await guard.request(action);
    await guard.choose("leave");

    expect(log).toEqual(["idle", "ask", `proceed ${action.kind}`]);
  });
});

describe("the guard", () => {
  it("waits for a running edit before it asks the keyboard", async () => {
    const { guard, deps } = setUp();
    let finishEdit!: () => void;
    deps.idle.mockReturnValueOnce(new Promise((r) => (finishEdit = r)));

    const request = guard.request({ kind: "close" });
    expect(deps.hasUnsavedChanges).not.toHaveBeenCalled();
    expect(guard.getState().phase).toBe("checking");

    finishEdit();
    await request;
    expect(guard.getState().phase).toBe("asking");
  });

  it("goes on without the dialog when the connection is gone", async () => {
    const { guard, deps } = setUp();
    const error = new ConnectionClosedError();
    deps.hasUnsavedChanges.mockRejectedValue(error);

    await guard.request({ kind: "quit" });

    expect(deps.report).toHaveBeenCalledWith(error);
    expect(deps.proceed).toHaveBeenCalledWith({ kind: "quit" });
  });

  it("keeps the first action while its dialog is open", async () => {
    const { guard, deps } = setUp();

    await guard.request({ kind: "disconnect" });
    await guard.request({ kind: "quit" });
    await guard.choose("save");

    expect(deps.proceed.mock.calls).toEqual([[{ kind: "disconnect" }]]);
  });

  it("closes the dialog and does not go on when the connection is lost during a save", async () => {
    const { guard, deps } = setUp();
    let failSave!: (e: unknown) => void;
    deps.save.mockReturnValueOnce(new Promise((_, r) => (failSave = r)));

    await guard.request({ kind: "disconnect" });
    const choice = guard.choose("save");
    guard.connectionLost();
    failSave(new ConnectionClosedError());
    await choice;

    expect(guard.getState()).toEqual({ phase: "idle" });
    expect(deps.proceed).not.toHaveBeenCalled();
  });
});

describe("readUnsavedChanges", () => {
  const conn = {} as RpcConnection;

  beforeEach(() => {
    call_rpc.mockReset();
  });

  it("reads the settings info when the keyboard has the service", async () => {
    call_rpc.mockResolvedValue({
      settings: { getInfo: Info.fromPartial({ unsaved: true }) },
    });

    expect(await readUnsavedChanges(conn, false)).toBe(true);
    expect(call_rpc.mock.calls).toEqual([[conn, { settings: { getInfo: true } }]]);
  });

  it("asks the keymap service without the settings service", async () => {
    call_rpc
      .mockRejectedValueOnce(new MetaError(ErrorConditions.RPC_NOT_FOUND))
      .mockResolvedValueOnce({ keymap: { checkUnsavedChanges: false } });

    expect(await readUnsavedChanges(conn, true)).toBe(false);
  });

  it("uses the last known state when a locked keyboard refuses", async () => {
    call_rpc
      .mockRejectedValueOnce(new MetaError(ErrorConditions.RPC_NOT_FOUND))
      .mockRejectedValueOnce(new MetaError(ErrorConditions.UNLOCK_REQUIRED));

    expect(await readUnsavedChanges(conn, true)).toBe(true);
  });

  it("throws when the connection is gone", async () => {
    call_rpc.mockRejectedValue(new ConnectionClosedError());

    await expect(readUnsavedChanges(conn, true)).rejects.toBeInstanceOf(
      ConnectionClosedError
    );
  });
});

describe("UnsavedChangesDialog", () => {
  const labels = () => screen.getAllByRole("button").map((b) => b.textContent);

  it("offers to leave the changes while locked, and to save them after the unlock", () => {
    const onChoice = vi.fn();
    const dialog = (locked: boolean) => (
      <UnsavedChangesDialog
        state={{ phase: "asking", action: { kind: "restart", half: 1 } }}
        locked={locked}
        settingsHalfName="Main"
        onChoice={onChoice}
      />
    );

    const { rerender } = render(dialog(true));
    expect(labels()).toEqual(["Leave them on the keyboard", "Cancel"]);
    expect(screen.getByText("A restart of the Main half loses them.")).toBeTruthy();
    fireEvent.click(screen.getByText("Leave them on the keyboard"));
    expect(onChoice).toHaveBeenLastCalledWith("leave");

    rerender(dialog(false));
    expect(labels()).toEqual(["Save", "Discard", "Cancel"]);
    fireEvent.click(screen.getByText("Discard"));
    expect(onChoice).toHaveBeenLastCalledWith("discard");
  });

  it("blocks the buttons while a choice is carried out", () => {
    render(
      <UnsavedChangesDialog
        state={{ phase: "working", action: { kind: "close" } }}
        locked={false}
        onChoice={() => {}}
      />
    );

    expect(
      screen.getAllByRole("button").every((b) => (b as HTMLButtonElement).disabled)
    ).toBe(true);
  });
});
