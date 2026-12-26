import { useCallback, useRef } from "react";
import { useNotices } from "../misc/Notices";

// Keep the user on the connection, and in the app, while something runs that must not be cut off
export function useLeaveBlock() {
  const { notify, dismiss } = useNotices();
  const blocks = useRef(new Set<{ text: string }>());

  // Refuse to leave until the returned function is called. The text tells the user what to wait for
  const block = useCallback(
    (text: string) => {
      const entry = { text };
      blocks.current.add(entry);

      return () => {
        if (blocks.current.delete(entry)) {
          dismiss(text);
        }
      };
    },
    [dismiss]
  );

  // Tell whether nothing is in the way, and tell the user what is
  const mayLeave = useCallback(() => {
    blocks.current.forEach(({ text }) => notify(text));
    return blocks.current.size === 0;
  }, [notify]);

  return { block, mayLeave };
}
