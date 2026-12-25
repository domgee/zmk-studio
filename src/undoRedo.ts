import { createContext, useCallback, useMemo, useRef, useState } from "react";

export type UndoCallback = () => Promise<void>;

export type DoCallback = () => Promise<UndoCallback>;

interface Action {
  doCb: DoCallback;
  // Set for the removal of a layer, whose undo needs the keyboard to still hold the layer
  removedLayerId?: number;
}

interface Entry extends Action {
  undoCb: UndoCallback;
}

export interface UndoRedo {
  // Run an action and record it when it succeeds. Failures go to onError, and the result tells which happened
  doIt: (doCb: DoCallback, removedLayerId?: number) => Promise<boolean>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  canUndo: boolean;
  canRedo: boolean;
  // Forget the history. An action that is still running is not recorded either
  reset: () => void;
  // Get the layers whose removal can still be undone
  removedLayerIds: () => number[];
  // Wait until every action started so far, and those started meanwhile, have finished
  idle: () => Promise<void>;
}

export function useUndoRedo(onError: (e: unknown) => void): UndoRedo {
  // Keep the lists in refs, so a queued action sees what the one before it left behind
  const undoStack = useRef<Entry[]>([]);
  const redoStack = useRef<Action[]>([]);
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
    (doCb: DoCallback, removedLayerId?: number) =>
      enqueue(async () => {
        const undoCb = await doCb();

        return () => {
          undoStack.current = [
            { doCb, undoCb, removedLayerId },
            ...undoStack.current,
          ];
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

      const [{ undoCb, ...action }, ...rest] = undoStack.current;
      await undoCb();

      return () => {
        undoStack.current = rest;
        redoStack.current = [action, ...redoStack.current];
      };
    });
  }, [enqueue]);

  const redo = useCallback(async () => {
    await enqueue(async () => {
      if (redoStack.current.length === 0) {
        return () => {};
      }

      const [action, ...rest] = redoStack.current;
      const undoCb = await action.doCb();

      return () => {
        redoStack.current = rest;
        undoStack.current = [{ ...action, undoCb }, ...undoStack.current];
      };
    });
  }, [enqueue]);

  const reset = useCallback(() => {
    generation.current++;
    undoStack.current = [];
    redoStack.current = [];
    updateStatus();
  }, [updateStatus]);

  const removedLayerIds = useCallback(
    () => undoStack.current.flatMap((e) => e.removedLayerId ?? []),
    []
  );

  const idle = useCallback(async () => {
    while (pending.current > 0) {
      await queue.current;
    }
  }, []);

  return useMemo(
    () => ({ doIt, undo, redo, reset, removedLayerIds, idle, ...status }),
    [doIt, undo, redo, reset, removedLayerIds, idle, status]
  );
}

export const UndoRedoContext = createContext<Pick<
  UndoRedo,
  "doIt" | "reset" | "removedLayerIds"
> | null>(null);
