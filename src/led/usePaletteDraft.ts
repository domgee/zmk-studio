import {
  type FocusEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { HexColor } from "../misc/color";

interface PaletteDraft {
  index: number;
  color: HexColor;
}

// Hold a colour of the palette while the user edits it, and hand it over once when the edit ends
export function usePaletteDraft(
  onDone: (index: number, color: HexColor) => void
) {
  const editorRef = useRef<HTMLLabelElement>(null);
  const [draft, setDraftState] = useState<PaletteDraft | undefined>();
  const latest = useRef(draft);

  const latestOnDone = useRef(onDone);
  latestOnDone.current = onDone;

  const setDraft = useCallback((value: PaletteDraft | undefined) => {
    latest.current = value;
    setDraftState(value);
  }, []);

  const commit = useCallback(() => {
    const { current } = latest;
    if (current) {
      setDraft(undefined);
      latestOnDone.current(current.index, current.color);
    }
  }, [setDraft]);

  // Leaving the section ends the edit too
  useEffect(() => commit, [commit]);

  const isEditing = draft !== undefined;
  useEffect(() => {
    if (!isEditing) {
      return;
    }

    // Do not rely on the focus alone, since a click does not always move it
    const onPointerDown = ({ target }: PointerEvent) => {
      if (!editorRef.current?.contains(target as Node)) {
        commit();
      }
    };

    const onKeyDown = ({ key }: KeyboardEvent) => {
      if (key === "Escape") {
        setDraft(undefined);
      } else if (key === "Enter") {
        commit();
      }
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [commit, isEditing, setDraft]);

  // Go on with the edit when only the window lost the focus, which the colour panel of the system can cause
  const onBlur = useCallback(
    ({ target }: FocusEvent) => {
      if (document.activeElement !== target) {
        commit();
      }
    },
    [commit]
  );

  return { draft, setDraft, editorRef, onBlur };
}
