import { createContext, useCallback, useMemo, useRef, useState } from "react";

export type UndoCallback = () => Promise<void>;

// Gives how to undo the action, or null when it was not applied and must not be recorded
export type DoCallback = () => Promise<UndoCallback | null>;

interface Action {
  doCb: DoCallback;
  // Set for the removal of a layer, whose undo needs the keyboard to still hold the layer
  removedLayerId?: number;
}

interface Entry extends Action {
  undoCb: UndoCallback;
}

export interface UndoRedo {
  // Run an action and record it when it succeeds. Failures go to onError, and the result tells whether it was applied
  doIt: (doCb: DoCallback, removedLayerId?: number) => Promise<boolean>;
  undo: () => Promise<void>;
  redo: () => Promise<void>;
  canUndo: boolean;
  canRedo: boolean;
  // Forget the history. An action that is still running is not recorded either
  reset: () => void;
  // Forget the history from inside an action, which is still recorded itself
  clearOlderHistory: () => void;
  // Get a number that changes whenever the history is forgotten
  historyId: () => number;
  // Call back in the queue right before every action, undo and redo, until the returned function is called
  onActionStart: (cb: () => void) => () => void;
  // Get the layers whose removal can still be undone
  removedLayerIds: () => number[];
  // Refuse new actions, undo and redo until the returned function is called. Actions started before still finish
  hold: () => () => void;
  held: boolean;
  isHeld: () => boolean;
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
  const holds = useRef(0);
  const historyNumber = useRef(0);
  const startCallbacks = useRef(new Set<() => void>());
  const [status, setStatus] = useState({
    canUndo: false,
    canRedo: false,
    held: false,
  });

  const updateStatus = useCallback(() => {
    const held = holds.current > 0;
    const free = pending.current === 0 && !held;
    setStatus({
      held,
      canUndo: free && undoStack.current.length > 0,
      canRedo: free && redoStack.current.length > 0,
    });
  }, []);

  // Run one action at a time. It returns how to record itself, or null when it was not applied
  const enqueue = useCallback(
    (action: () => Promise<(() => void) | null>): Promise<boolean> => {
      if (holds.current > 0) {
        return Promise.resolve(false);
      }

      pending.current++;
      updateStatus();

      const result = queue.current.then(async () => {
        const startedIn = generation.current;

        try {
          startCallbacks.current.forEach((cb) => cb());
          const record = await action();

          if (record && startedIn === generation.current) {
            record();
          }

          return record !== null;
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
        if (!undoCb) {
          return null;
        }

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
        return null;
      }

      const [entry] = undoStack.current;
      const { undoCb, ...action } = entry;
      await undoCb();

      return () => {
        undoStack.current = undoStack.current.filter((e) => e !== entry);
        redoStack.current = [action, ...redoStack.current];
      };
    });
  }, [enqueue]);

  const redo = useCallback(async () => {
    await enqueue(async () => {
      if (redoStack.current.length === 0) {
        return null;
      }

      const [action] = redoStack.current;
      const undoCb = await action.doCb();
      if (!undoCb) {
        return null;
      }

      return () => {
        // The redo can have cleared the older history
        redoStack.current = redoStack.current.filter((a) => a !== action);
        undoStack.current = [{ ...action, undoCb }, ...undoStack.current];
      };
    });
  }, [enqueue]);

  const clearOlderHistory = useCallback(() => {
    historyNumber.current++;
    undoStack.current = [];
    redoStack.current = [];
    updateStatus();
  }, [updateStatus]);

  const reset = useCallback(() => {
    generation.current++;
    clearOlderHistory();
  }, [clearOlderHistory]);

  const historyId = useCallback(() => historyNumber.current, []);

  const onActionStart = useCallback((cb: () => void) => {
    startCallbacks.current.add(cb);
    return () => {
      startCallbacks.current.delete(cb);
    };
  }, []);

  const hold = useCallback(() => {
    holds.current++;
    updateStatus();

    let released = false;
    return () => {
      if (!released) {
        released = true;
        holds.current--;
        updateStatus();
      }
    };
  }, [updateStatus]);

  const isHeld = useCallback(() => holds.current > 0, []);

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
    () => ({
      doIt,
      undo,
      redo,
      reset,
      clearOlderHistory,
      historyId,
      onActionStart,
      removedLayerIds,
      hold,
      isHeld,
      idle,
      ...status,
    }),
    [
      doIt,
      undo,
      redo,
      reset,
      clearOlderHistory,
      historyId,
      onActionStart,
      removedLayerIds,
      hold,
      isHeld,
      idle,
      status,
    ]
  );
}

export const UndoRedoContext = createContext<Pick<
  UndoRedo,
  | "doIt"
  | "reset"
  | "clearOlderHistory"
  | "historyId"
  | "onActionStart"
  | "removedLayerIds"
> | null>(null);
