import { errorText, isConnectionGone } from "../rpc/errors";

export type GuardAction =
  | { kind: "close" }
  | { kind: "quit" }
  | { kind: "disconnect" }
  | { kind: "restart"; half: number }
  // Go on to the firmware update, which needs the connection
  | { kind: "update" };

// Leave means to go on without a request, whatever the keyboard holds
export type GuardChoice = "save" | "discard" | "leave" | "cancel";

export type GuardState =
  | { phase: "idle" }
  // Wait for running edits and the answer of the keyboard
  | { phase: "checking"; action: GuardAction }
  // The dialog is open. With checkFailed it is not known whether there are unsaved changes
  | {
      phase: "asking";
      action: GuardAction;
      error?: string;
      checkFailed?: boolean;
    }
  // Save or discard is running, with the dialog still open
  | { phase: "working"; action: GuardAction }
  // The action itself is running, with the dialog closed
  | { phase: "leaving"; action: GuardAction };

export interface GuardDeps {
  // Tell whether nothing runs that must not be cut off. It tells the user what does
  mayLeave: () => boolean;
  // Take over what the user typed in a field but did not confirm
  commitInput: () => void;
  // Refuse new edits until the returned function is called
  hold: () => () => void;
  // Wait until every running edit has been answered
  idle: () => Promise<void>;
  // Ask the keyboard. It throws when the keyboard gives no usable answer
  hasUnsavedChanges: () => Promise<boolean>;
  save: () => Promise<void>;
  discard: () => Promise<void>;
  proceed: (action: GuardAction) => Promise<void>;
  report: (e: unknown) => void;
}

export interface UnsavedGuard {
  getState: () => GuardState;
  subscribe: (listener: () => void) => () => void;
  request: (action: GuardAction) => Promise<void>;
  choose: (choice: GuardChoice) => Promise<void>;
  // Close the dialog, since its choices need the connection
  connectionLost: () => void;
  // Drop an update that is being decided, since the user cancelled it
  cancelUpdate: () => void;
}

export function createUnsavedGuard(deps: GuardDeps): UnsavedGuard {
  let state: GuardState = { phase: "idle" };
  let release: (() => void) | undefined;
  const listeners = new Set<() => void>();

  const getState = () => state;

  const setState = (next: GuardState) => {
    // Keep edits out from the start of the check until the action is done or cancelled
    if (next.phase === "idle") {
      release?.();
      release = undefined;
    } else {
      release ??= deps.hold();
    }

    state = next;
    listeners.forEach((l) => l());
  };

  const proceed = async (action: GuardAction) => {
    // Ask again, since a firmware copy can have started during the check
    if (!deps.mayLeave()) {
      setState({ phase: "idle" });
      return;
    }

    setState({ phase: "leaving", action });

    try {
      await deps.proceed(action);
    } catch (e) {
      deps.report(e);
    }

    setState({ phase: "idle" });
  };

  return {
    getState,

    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async request(action) {
      // Finish the action that is already being decided first
      if (state.phase !== "idle") {
        return;
      }

      if (!deps.mayLeave()) {
        return;
      }

      // Do this before edits are refused
      deps.commitInput();
      const checking: GuardState = { phase: "checking", action };
      setState(checking);

      let unsaved = false;
      try {
        await deps.idle();
        unsaved = await deps.hasUnsavedChanges();
      } catch (e) {
        // The update was dropped, and the user knows
        if (getState() !== checking) {
          return;
        }

        // Without the connection nothing can be updated, and the update tells so itself
        if (action.kind === "update" && isConnectionGone(e)) {
          setState({ phase: "idle" });
          return;
        }

        deps.report(e);

        if (!isConnectionGone(e)) {
          setState({ phase: "asking", action, checkFailed: true });
          return;
        }

        // Go on without the dialog, since nothing can be saved or discarded anymore
      }

      if (getState() !== checking) {
        return;
      }

      if (unsaved) {
        setState({ phase: "asking", action });
      } else {
        await proceed(action);
      }
    },

    async choose(choice) {
      if (state.phase !== "asking") {
        return;
      }

      const { action } = state;

      if (choice === "cancel") {
        setState({ phase: "idle" });
        return;
      }

      if (choice === "leave") {
        // An update restarts the keyboard, which would lose the changes
        if (action.kind === "update") {
          return;
        }

        await proceed(action);
        return;
      }

      const working: GuardState = { phase: "working", action };
      setState(working);

      let error: string | undefined;
      try {
        await (choice === "save" ? deps.save() : deps.discard());
      } catch (e) {
        error = errorText(e) ?? "The connection to the keyboard is closed.";
      }

      // The connection was lost meanwhile
      if (getState() !== working) {
        return;
      }

      if (error) {
        setState({ phase: "asking", action, error });
      } else {
        await proceed(action);
      }
    },

    connectionLost() {
      // The other actions go on without the check
      const endsCheck =
        state.phase === "checking" && state.action.kind === "update";

      if (
        endsCheck ||
        state.phase === "asking" ||
        state.phase === "working"
      ) {
        setState({ phase: "idle" });
      }
    },

    cancelUpdate() {
      if (state.phase !== "idle" && state.action.kind === "update") {
        setState({ phase: "idle" });
      }
    },
  };
}
