import { errorText } from "../rpc/errors";

export type GuardAction =
  | { kind: "close" }
  | { kind: "quit" }
  | { kind: "disconnect" }
  | { kind: "restart"; half: number };

export type GuardChoice = "save" | "discard" | "leave" | "cancel";

export type GuardState =
  | { phase: "idle" }
  // Wait for running edits and the answer of the keyboard
  | { phase: "checking"; action: GuardAction }
  // The dialog is open
  | { phase: "asking"; action: GuardAction; error?: string }
  // Save or discard is running, with the dialog still open
  | { phase: "working"; action: GuardAction };

export interface GuardDeps {
  // Wait until every running edit has been answered
  idle: () => Promise<void>;
  // Ask the keyboard. It throws when the connection is gone
  hasUnsavedChanges: () => Promise<boolean>;
  save: () => Promise<void>;
  discard: () => Promise<void>;
  proceed: (action: GuardAction) => void;
  report: (e: unknown) => void;
}

export interface UnsavedGuard {
  getState: () => GuardState;
  subscribe: (listener: () => void) => () => void;
  request: (action: GuardAction) => Promise<void>;
  choose: (choice: GuardChoice) => Promise<void>;
  // Close the dialog, since its choices need the connection
  connectionLost: () => void;
}

export function createUnsavedGuard(deps: GuardDeps): UnsavedGuard {
  let state: GuardState = { phase: "idle" };
  const listeners = new Set<() => void>();

  const getState = () => state;

  const setState = (next: GuardState) => {
    state = next;
    listeners.forEach((l) => l());
  };

  const proceed = (action: GuardAction) => {
    setState({ phase: "idle" });
    deps.proceed(action);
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

      setState({ phase: "checking", action });

      let unsaved = false;
      try {
        await deps.idle();
        unsaved = await deps.hasUnsavedChanges();
      } catch (e) {
        // Go on without the dialog, since nothing can be saved or discarded anymore
        deps.report(e);
      }

      if (unsaved) {
        setState({ phase: "asking", action });
      } else {
        proceed(action);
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
        proceed(action);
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
        proceed(action);
      }
    },

    connectionLost() {
      if (state.phase === "asking" || state.phase === "working") {
        setState({ phase: "idle" });
      }
    },
  };
}
