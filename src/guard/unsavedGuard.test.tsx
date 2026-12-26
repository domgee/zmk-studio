// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ErrorConditions,
  MetaError,
  NoResponseError,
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
  { kind: "update" },
];

function setUp({ unsaved = true } = {}) {
  const log: string[] = [];
  const step = (name: string) =>
    vi.fn(async () => {
      log.push(name);
    });
  const release = vi.fn(() => {
    log.push("release");
  });
  const deps = {
    mayLeave: vi.fn(() => true),
    commitInput: vi.fn(() => {
      log.push("commit");
    }),
    hold: vi.fn(() => {
      log.push("hold");
      return release;
    }),
    idle: step("idle"),
    hasUnsavedChanges: vi.fn(async () => {
      log.push("ask");
      return unsaved;
    }),
    save: step("save"),
    discard: step("discard"),
    proceed: vi.fn(async (action: GuardAction) => {
      log.push(`proceed ${action.kind}`);
    }),
    report: vi.fn(),
  };

  return { log, deps, release, guard: createUnsavedGuard(deps) };
}

describe.each(actions)("the guard on $kind $half", (action) => {
  it("goes on at once without unsaved changes", async () => {
    const { guard, log } = setUp({ unsaved: false });

    await guard.request(action);

    expect(log).toEqual([
      "commit",
      "hold",
      "idle",
      "ask",
      `proceed ${action.kind}`,
      "release",
    ]);
    expect(guard.getState()).toEqual({ phase: "idle" });
  });

  it("does nothing while something runs that must not be cut off", async () => {
    const { guard, log, deps } = setUp();
    deps.mayLeave.mockReturnValue(false);

    await guard.request(action);

    expect(log).toEqual([]);
    expect(guard.getState()).toEqual({ phase: "idle" });
  });

  it("saves or discards before it goes on", async () => {
    for (const choice of ["save", "discard"] as const) {
      const { guard, log, deps } = setUp();

      await guard.request(action);
      expect(guard.getState()).toEqual({ phase: "asking", action });
      expect(deps.proceed).not.toHaveBeenCalled();

      await guard.choose(choice);
      expect(log).toEqual([
        "commit",
        "hold",
        "idle",
        "ask",
        choice,
        `proceed ${action.kind}`,
        "release",
      ]);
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

    expect(log).toEqual(["commit", "hold", "idle", "ask", "release"]);
    expect(guard.getState()).toEqual({ phase: "idle" });
  });

  it("goes on without a request when the changes are left on the keyboard, except for an update", async () => {
    const { guard, log } = setUp();

    await guard.request(action);
    await guard.choose("leave");

    if (action.kind === "update") {
      expect(log).toEqual(["commit", "hold", "idle", "ask"]);
      expect(guard.getState()).toEqual({ phase: "asking", action });
      return;
    }

    expect(log).toEqual([
      "commit",
      "hold",
      "idle",
      "ask",
      `proceed ${action.kind}`,
      "release",
    ]);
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

  it("asks when the check fails on a live connection", async () => {
    const { guard, deps } = setUp();
    deps.hasUnsavedChanges.mockRejectedValue(new NoResponseError());

    await guard.request({ kind: "restart", half: 0 });
    expect(guard.getState()).toMatchObject({
      phase: "asking",
      checkFailed: true,
    });
    expect(deps.proceed).not.toHaveBeenCalled();

    await guard.choose("leave");
    expect(deps.proceed).toHaveBeenCalledTimes(1);
  });

  it("keeps edits out until the action has finished, and reports its failure", async () => {
    const { guard, deps, release } = setUp({ unsaved: false });
    const error = new UserError("Refused");
    let fail!: (e: unknown) => void;
    deps.proceed.mockReturnValueOnce(new Promise((_, r) => (fail = r)));

    const request = guard.request({ kind: "restart", half: 1 });
    await vi.waitFor(() => expect(deps.proceed).toHaveBeenCalled());
    expect(release).not.toHaveBeenCalled();

    fail(error);
    await request;
    expect(deps.report).toHaveBeenCalledWith(error);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("keeps the first action while its dialog is open", async () => {
    const { guard, deps } = setUp();

    await guard.request({ kind: "disconnect" });
    await guard.request({ kind: "quit" });
    await guard.choose("save");

    expect(deps.proceed.mock.calls).toEqual([[{ kind: "disconnect" }]]);
  });

  it("closes the dialog and does not go on when the connection is lost during a save", async () => {
    const { guard, deps, release } = setUp();
    let failSave!: (e: unknown) => void;
    deps.save.mockReturnValueOnce(new Promise((_, r) => (failSave = r)));

    await guard.request({ kind: "disconnect" });
    const choice = guard.choose("save");
    guard.connectionLost();
    expect(release).toHaveBeenCalledTimes(1);
    failSave(new ConnectionClosedError());
    await choice;

    expect(guard.getState()).toEqual({ phase: "idle" });
    expect(deps.proceed).not.toHaveBeenCalled();
  });
});

describe("the guard before an update", () => {
  const action: GuardAction = { kind: "update" };

  it("does not go on when the connection is lost while edits finish", async () => {
    const { guard, deps, release } = setUp({ unsaved: false });
    let finishEdit!: () => void;
    deps.idle.mockReturnValueOnce(new Promise((r) => (finishEdit = r)));

    const request = guard.request(action);
    guard.connectionLost();
    expect(guard.getState()).toEqual({ phase: "idle" });
    finishEdit();
    await request;

    expect(deps.proceed).not.toHaveBeenCalled();
    expect(guard.getState()).toEqual({ phase: "idle" });
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("does not go on when the connection is lost before the answer is used", async () => {
    const { guard, deps } = setUp({ unsaved: true });
    let answer!: (unsaved: boolean) => void;
    deps.hasUnsavedChanges.mockReturnValueOnce(
      new Promise((r) => (answer = r))
    );

    const request = guard.request(action);
    await vi.waitFor(() => expect(deps.hasUnsavedChanges).toHaveBeenCalled());
    guard.connectionLost();
    answer(true);
    await request;

    expect(deps.proceed).not.toHaveBeenCalled();
    expect(guard.getState()).toEqual({ phase: "idle" });
  });

  it("does not go on after an error of a connection that is gone, and leaves the text to the update", async () => {
    const { guard, deps } = setUp();
    deps.hasUnsavedChanges.mockRejectedValue(new ConnectionClosedError());

    await guard.request(action);

    expect(deps.proceed).not.toHaveBeenCalled();
    expect(deps.report).not.toHaveBeenCalled();
    expect(guard.getState()).toEqual({ phase: "idle" });
  });

  it("is dropped when the user cancels the update, but no other action is", async () => {
    const { guard, deps } = setUp();
    await guard.request(action);
    guard.cancelUpdate();
    expect(guard.getState()).toEqual({ phase: "idle" });

    await guard.request({ kind: "quit" });
    guard.cancelUpdate();
    expect(guard.getState().phase).toBe("asking");
    expect(deps.proceed).not.toHaveBeenCalled();
  });
});

describe("the guard while a firmware copy starts", () => {
  it("does not go on when the copy started during the check", async () => {
    const { guard, deps, release } = setUp({ unsaved: false });
    deps.mayLeave.mockReturnValueOnce(true).mockReturnValue(false);

    await guard.request({ kind: "quit" });

    expect(deps.proceed).not.toHaveBeenCalled();
    expect(guard.getState()).toEqual({ phase: "idle" });
    expect(release).toHaveBeenCalledTimes(1);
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

    expect(await readUnsavedChanges(conn, () => false)).toBe(true);
    expect(call_rpc.mock.calls).toEqual([
      [conn, { settings: { getInfo: true } }, undefined],
    ]);
  });

  it("asks the keymap service without the settings service", async () => {
    call_rpc
      .mockRejectedValueOnce(new MetaError(ErrorConditions.RPC_NOT_FOUND))
      .mockResolvedValueOnce({ keymap: { checkUnsavedChanges: false } });

    expect(await readUnsavedChanges(conn, () => false)).toBe(false);
  });

  it("trusts a change the keyboard told about over the check, which leaves out layer names", async () => {
    call_rpc
      .mockRejectedValueOnce(new MetaError(ErrorConditions.RPC_NOT_FOUND))
      .mockResolvedValueOnce({ keymap: { checkUnsavedChanges: false } });

    expect(await readUnsavedChanges(conn, () => true)).toBe(true);
  });

  it("throws when a reply lacks the answer", async () => {
    call_rpc
      .mockRejectedValueOnce(new MetaError(ErrorConditions.RPC_NOT_FOUND))
      .mockResolvedValueOnce({ keymap: {} });

    await expect(readUnsavedChanges(conn, () => false)).rejects.toBeInstanceOf(
      NoResponseError
    );
  });

  it("throws other errors of a live connection", async () => {
    call_rpc
      .mockRejectedValueOnce(new MetaError(ErrorConditions.RPC_NOT_FOUND))
      .mockRejectedValueOnce(new MetaError(ErrorConditions.GENERIC));

    await expect(readUnsavedChanges(conn, () => true)).rejects.toBeInstanceOf(
      MetaError
    );
  });

  it("uses the last known state when a locked keyboard refuses", async () => {
    call_rpc
      .mockRejectedValueOnce(new MetaError(ErrorConditions.RPC_NOT_FOUND))
      .mockRejectedValueOnce(new MetaError(ErrorConditions.UNLOCK_REQUIRED));

    expect(await readUnsavedChanges(conn, () => true)).toBe(true);
  });

  it("throws when the connection is gone", async () => {
    call_rpc.mockRejectedValue(new ConnectionClosedError());

    await expect(readUnsavedChanges(conn, () => true)).rejects.toBeInstanceOf(
      ConnectionClosedError
    );
  });
});

describe("UnsavedChangesDialog", () => {
  const labels = () => screen.getAllByRole("button").map((b) => b.textContent);

  const dialog = (
    action: GuardAction,
    props: { locked: boolean; checkFailed?: boolean },
    onChoice = vi.fn()
  ) => (
    <UnsavedChangesDialog
      state={{ phase: "asking", action, checkFailed: props.checkFailed }}
      locked={props.locked}
      storageBroken={false}
      onChoice={onChoice}
    />
  );

  it("offers to leave the changes while locked, and to save them after the unlock", () => {
    const onChoice = vi.fn();
    const { rerender } = render(
      dialog({ kind: "quit" }, { locked: true }, onChoice)
    );
    expect(labels()).toEqual(["Leave them on the keyboard", "Cancel"]);
    fireEvent.click(screen.getByText("Leave them on the keyboard"));
    expect(onChoice).toHaveBeenLastCalledWith("leave");

    rerender(dialog({ kind: "quit" }, { locked: false }, onChoice));
    expect(labels()).toEqual(["Save", "Discard", "Cancel"]);
    fireEvent.click(screen.getByText("Discard"));
    expect(onChoice).toHaveBeenLastCalledWith("discard");
  });

  it("only cancels a restart while locked, since it needs the unlock", () => {
    const restart: GuardAction = { kind: "restart", half: 1 };
    const { rerender } = render(dialog(restart, { locked: true }));
    expect(labels()).toEqual(["Cancel"]);
    expect(screen.getByText(/The restart needs the unlock too/)).toBeTruthy();

    rerender(dialog(restart, { locked: false }));
    expect(labels()).toEqual(["Save", "Discard", "Cancel"]);
  });

  it("only cancels an update while locked or after a failed check", () => {
    const update: GuardAction = { kind: "update" };
    const { rerender } = render(dialog(update, { locked: true }));
    expect(labels()).toEqual(["Cancel"]);
    expect(
      screen.getByText("Press the Studio unlock key first.")
    ).toBeTruthy();

    rerender(dialog(update, { locked: false, checkFailed: true }));
    expect(labels()).toEqual(["Cancel"]);

    rerender(dialog(update, { locked: false }));
    expect(labels()).toEqual(["Save", "Discard", "Cancel"]);
  });

  it("offers to continue when the check failed", () => {
    render(dialog({ kind: "quit" }, { locked: false, checkFailed: true }));

    expect(labels()).toEqual(["Continue anyway", "Cancel"]);
    expect(
      screen.getByText("The app could not check for unsaved changes.")
    ).toBeTruthy();
  });

  it("blocks the buttons while a choice is carried out", () => {
    render(
      <UnsavedChangesDialog
        state={{ phase: "working", action: { kind: "close" } }}
        locked={false}
        storageBroken={false}
        onChoice={() => {}}
      />
    );

    expect(
      screen.getAllByRole("button").every((b) => (b as HTMLButtonElement).disabled)
    ).toBe(true);
  });
});
