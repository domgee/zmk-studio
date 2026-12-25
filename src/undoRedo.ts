import { createContext, useCallback, useMemo, useRef, useState } from "react";

export type UndoCallback = () => Promise<void>;

export type DoCallback = () => Promise<UndoCallback>;

interface Entry {
  doCb: DoCallback;
  undoCb: UndoCallback;
}

export interface UndoRedo {
  // Run an action and record it when it succeeds. Failures go to onError, and the result tells which happened
  doIt: (doCb: DoCallback) => Promise<boolean>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  canUndo: boolean;
  canRedo: boolean;
  // Forget the history. An action that is still running is not recorded either
  reset: () => void;
  // Wait until every action started so far, and those started meanwhile, have finished
  idle: () => Promise<void>;
}

export function useUndoRedo(onError: (e: unknown) => void): UndoRedo {
  // Keep the lists in refs, so a queued action sees what the one before it left behind
  const undoStack = useRef<Entry[]>([]);
  const redoStack = useRef<DoCallback[]>([]);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const pending = useRef(0);
  const generation = useRef(0);
  const [status, setStatus] = useState({ canUndo: false, canRedo: false });

  const updateStatus = useCallback(() => {
    const free = pending.current === 0;
    setStatus({
      canUndo: free && undoStack.current.length > 0,
      canRedo: free && redoStack.current.length > 0,
    });
  }, []);

  // Run one action at a time. It returns how to record itself, and nothing is recorded when it fails
  const enqueue = useCallback(
    (action: () => Promise<() => void>): Promise<boolean> => {
      pending.current++;
      updateStatus();

      const result = queue.current.then(async () => {
        const startedIn = generation.current;

        try {
          const record = await action();

          if (startedIn === generation.current) {
            record();
          }

          return true;
        } catch (e) {
          onError(e);
          return false;
        } finally {
          pending.current--;
          updateStatus();
        }
      });

      queue.current = result;
      return result;
    },
    [onError, updateStatus]
  );

  const doIt = useCallback(
    (doCb: DoCallback) =>
      enqueue(async () => {
        const undoCb = await doCb();

        return () => {
          undoStack.current = [{ doCb, undoCb }, ...undoStack.current];
          redoStack.current = [];
        };
      }),
    [enqueue]
  );

  const undo = useCallback(async () => {
    await enqueue(async () => {
      if (undoStack.current.length === 0) {
        return () => {};
      }

      const [{ doCb, undoCb }, ...rest] = undoStack.current;
      await undoCb();

      return () => {
        undoStack.current = rest;
        redoStack.current = [doCb, ...redoStack.current];
      };
    });
  }, [enqueue]);

  const redo = useCallback(async () => {
    await enqueue(async () => {
      if (redoStack.current.length === 0) {
        return () => {};
      }

      const [doCb, ...rest] = redoStack.current;
      const undoCb = await doCb();

      return () => {
        redoStack.current = rest;
        undoStack.current = [{ doCb, undoCb }, ...undoStack.current];
      };
    });
  }, [enqueue]);

  const reset = useCallback(() => {
    generation.current++;
    undoStack.current = [];
    redoStack.current = [];
    updateStatus();
  }, [updateStatus]);

  const idle = useCallback(async () => {
    while (pending.current > 0) {
      await queue.current;
    }
  }, []);

  return useMemo(
    () => ({ doIt, undo, redo, reset, idle, ...status }),
    [doIt, undo, redo, reset, idle, status]
  );
}

export const UndoRedoContext = createContext<UndoRedo["doIt"] | null>(null);
