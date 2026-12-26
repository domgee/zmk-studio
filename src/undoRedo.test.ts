// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useUndoRedo } from "./undoRedo";

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function setUp() {
  const onError = vi.fn();
  const { result } = renderHook(() => useUndoRedo(onError));
  return { onError, history: result };
}

describe("useUndoRedo", () => {
  it("moves an action between the lists", async () => {
    const { history } = setUp();
    const undoCb = vi.fn(async () => {});
    const doCb = vi.fn(async () => undoCb);

    await act(() => history.current.doIt(doCb));
    expect(history.current).toMatchObject({ canUndo: true, canRedo: false });

    await act(() => history.current.undo());
    expect(undoCb).toHaveBeenCalledTimes(1);
    expect(history.current).toMatchObject({ canUndo: false, canRedo: true });

    await act(() => history.current.redo());
    expect(doCb).toHaveBeenCalledTimes(2);
    expect(history.current).toMatchObject({ canUndo: true, canRedo: false });
  });

  it("does not record a failed action and stays usable", async () => {
    const { history, onError } = setUp();
    const error = new Error("refused");

    let done: boolean | undefined;
    await act(async () => {
      done = await history.current.doIt(async () => {
        throw error;
      });
    });

    expect(done).toBe(false);
    expect(onError).toHaveBeenCalledWith(error);
    expect(history.current).toMatchObject({ canUndo: false, canRedo: false });

    await act(() => history.current.doIt(async () => async () => {}));
    expect(history.current.canUndo).toBe(true);
  });

  it("leaves both lists as they were when an undo fails", async () => {
    const { history, onError } = setUp();
    const undoCb = vi.fn().mockRejectedValueOnce(new Error("refused"));
    await act(() => history.current.doIt(async () => undoCb));

    await act(() => history.current.undo());
    expect(onError).toHaveBeenCalledTimes(1);
    expect(history.current).toMatchObject({ canUndo: true, canRedo: false });

    await act(() => history.current.undo());
    expect(undoCb).toHaveBeenCalledTimes(2);
    expect(history.current).toMatchObject({ canUndo: false, canRedo: true });
  });

  it("leaves both lists as they were when a redo fails", async () => {
    const { history, onError } = setUp();
    const doCb = vi
      .fn()
      .mockResolvedValueOnce(async () => {})
      .mockRejectedValueOnce(new Error("refused"))
      .mockResolvedValueOnce(async () => {});
    await act(() => history.current.doIt(doCb));
    await act(() => history.current.undo());

    await act(() => history.current.redo());
    expect(onError).toHaveBeenCalledTimes(1);
    expect(history.current).toMatchObject({ canUndo: false, canRedo: true });

    await act(() => history.current.redo());
    expect(history.current).toMatchObject({ canUndo: true, canRedo: false });
  });

  it("runs rapid actions one after the other, records them all and is idle after the last", async () => {
    const { history } = setUp();
    const gates = [deferred(), deferred(), deferred()];
    const log: string[] = [];
    let idle = false;

    await act(async () => {
      gates.forEach((gate, i) =>
        history.current.doIt(async () => {
          log.push(`start ${i}`);
          await gate.promise;
          log.push(`end ${i}`);
          return async () => {
            log.push(`undo ${i}`);
          };
        })
      );
      history.current.idle().then(() => (idle = true));
    });
    expect(log).toEqual(["start 0"]);

    // Open the last gate first, which must not change the order
    await act(async () => gates[2].resolve());
    await act(async () => gates[0].resolve());
    expect(idle).toBe(false);
    await act(async () => gates[1].resolve());

    expect(log).toEqual([
      "start 0",
      "end 0",
      "start 1",
      "end 1",
      "start 2",
      "end 2",
    ]);
    expect(idle).toBe(true);

    log.length = 0;
    await act(async () => {
      history.current.undo();
      history.current.undo();
      history.current.undo();
      history.current.undo();
      await history.current.idle();
    });
    expect(log).toEqual(["undo 2", "undo 1", "undo 0"]);
  });

  it("does not record an action that was running when the history was reset", async () => {
    const { history } = setUp();
    const gate = deferred();

    await act(async () => {
      history.current.doIt(async () => {
        await gate.promise;
        return async () => {};
      });
    });
    await act(async () => {
      history.current.reset();
      gate.resolve();
      await history.current.idle();
    });

    expect(history.current).toMatchObject({ canUndo: false, canRedo: false });
  });

  it("refuses new actions, undo and redo while it is held, but finishes the running one", async () => {
    const { history } = setUp();
    const gate = deferred();
    const undoCb = vi.fn(async () => {});
    const refused = vi.fn(async () => async () => {});
    let release!: () => void;

    await act(async () => {
      history.current.doIt(async () => {
        await gate.promise;
        return undoCb;
      });
      release = history.current.hold();
      expect(await history.current.doIt(refused)).toBe(false);
      gate.resolve();
      await history.current.idle();
      await history.current.undo();
    });

    expect(refused).not.toHaveBeenCalled();
    expect(undoCb).not.toHaveBeenCalled();
    expect(history.current).toMatchObject({ held: true, canUndo: false });

    act(release);
    expect(history.current).toMatchObject({ held: false, canUndo: true });
  });

  it("records an action that clears the older history, also as a redo", async () => {
    const { history } = setUp();
    let clears = false;
    const log: string[] = [];
    const add = (name: string) =>
      act(() =>
        history.current.doIt(async () => {
          if (clears) {
            history.current.clearOlderHistory();
          }

          return async () => {
            log.push(name);
          };
        })
      );

    await add("first");
    await add("second");
    await add("third");
    const oldId = history.current.historyId();
    await act(() => history.current.undo());
    await act(() => history.current.undo());
    log.length = 0;

    clears = true;
    await act(() => history.current.redo());
    expect(history.current.historyId()).not.toBe(oldId);
    expect(history.current).toMatchObject({ canUndo: true, canRedo: false });

    await act(() => history.current.undo());
    expect(log).toEqual(["second"]);
    expect(history.current).toMatchObject({ canUndo: false, canRedo: true });
  });

  it("calls back in the queue before every action, undo and redo", async () => {
    const { history } = setUp();
    const log: string[] = [];
    const stop = history.current.onActionStart(() => log.push("start"));
    const action = async () => {
      log.push("do");
      return async () => {
        log.push("undo");
      };
    };

    await act(async () => {
      history.current.doIt(action);
      history.current.doIt(action);
      history.current.undo();
      await history.current.redo();
    });
    stop();
    await act(() => history.current.undo());

    expect(log).toEqual([
      ...["start", "do", "start", "do", "start", "undo", "start", "do"],
      "undo",
    ]);
  });

  it("does not record an action that was not applied", async () => {
    const { history, onError } = setUp();

    let done: boolean | undefined;
    await act(async () => {
      done = await history.current.doIt(async () => null);
    });

    expect(done).toBe(false);
    expect(onError).not.toHaveBeenCalled();
    expect(history.current.canUndo).toBe(false);
  });
});
