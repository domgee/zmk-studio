import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { createUnsavedGuard, type GuardDeps } from "./unsavedGuard";

// Run every way out of a connection through one guard, the close button and the Quit item of the app included
export function useUnsavedGuard(
  deps: Omit<GuardDeps, "commitInput">,
  connected: boolean
) {
  const latest = useRef(deps);
  latest.current = deps;

  const [guard] = useState(() =>
    createUnsavedGuard({
      mayLeave: () => latest.current.mayLeave(),
      commitInput: () => {
        // Number fields commit when they lose the focus
        if (document.activeElement instanceof HTMLElement) {
          document.activeElement.blur();
        }
      },
      hold: () => latest.current.hold(),
      idle: () => latest.current.idle(),
      hasUnsavedChanges: () => latest.current.hasUnsavedChanges(),
      save: () => latest.current.save(),
      discard: () => latest.current.discard(),
      proceed: (action) => latest.current.proceed(action),
      report: (e) => latest.current.report(e),
    })
  );
  const state = useSyncExternalStore(guard.subscribe, guard.getState);

  useEffect(() => {
    if (!connected) {
      guard.connectionLost();
    }
  }, [connected, guard]);

  useEffect(() => {
    const unlisteners = [
      getCurrentWindow().onCloseRequested((event) => {
        event.preventDefault();
        guard.request({ kind: "close" });
      }),
      listen("quit-requested", () => {
        guard.request({ kind: "quit" });
      }),
    ];

    return () => {
      unlisteners.forEach((u) => u.then((unlisten) => unlisten()));
    };
  }, [guard]);

  return { guard, state };
}
