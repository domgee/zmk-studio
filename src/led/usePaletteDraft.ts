import {
  type FocusEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import { type HexColor, parseHexColor } from "../misc/color";

interface PaletteDraft {
  index: number;
  // What the user entered, which is not always a colour
  text: string;
}

const dropsDraft = (target: EventTarget | null) =>
  target instanceof Element && !!target.closest("[data-drops-draft]");

// Hold a colour of the palette while the user edits it, and hand it over once when the edit ends
export function usePaletteDraft(
  onDone: (index: number, color: HexColor) => void
) {
  const editorRef = useRef<HTMLDivElement>(null);
  const [draft, setDraftState] = useState<PaletteDraft | undefined>();
  const [isRefused, setIsRefused] = useState(false);
  const latest = useRef(draft);

  const latestOnDone = useRef(onDone);
  latestOnDone.current = onDone;

  const setDraft = useCallback((value: PaletteDraft | undefined) => {
    latest.current = value;
    setDraftState(value);
    setIsRefused(false);
  }, []);

  const commit = useCallback(() => {
    const { current } = latest;
    if (!current) {
      return;
    }

    const color = parseHexColor(current.text);
    if (!color) {
      setIsRefused(true);
      return;
    }

    setDraft(undefined);
    latestOnDone.current(current.index, color);
  }, [setDraft]);

  // Leaving the section ends the edit too
  useEffect(() => commit, [commit]);

  // End the edit for what the user went on to
  const leaveFor = useCallback(
    (target: EventTarget | null) => {
      if (dropsDraft(target)) {
        setDraft(undefined);
      } else {
        commit();
      }
    },
    [commit, setDraft]
  );

  const isEditing = draft !== undefined;
  useEffect(() => {
    if (!isEditing) {
      return;
    }

    // Do not rely on the focus alone, since a click does not always move it
    const onPointerDown = ({ target }: PointerEvent) => {
      if (!editorRef.current?.contains(target as Node)) {
        leaveFor(target);
      }
    };

    const onKeyDown = ({ key }: KeyboardEvent) => {
      if (key === "Escape") {
        setDraft(undefined);
      } else if (
        key === "Enter" &&
        editorRef.current?.contains(document.activeElement)
      ) {
        commit();
      }
    };

    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [commit, isEditing, leaveFor, setDraft]);

  // Go on with the edit when only the window lost the focus, which the colour panel of the system can cause
  const onBlur = useCallback(
    ({ target, relatedTarget }: FocusEvent) => {
      if (
        document.activeElement !== target &&
        !editorRef.current?.contains(relatedTarget)
      ) {
        leaveFor(relatedTarget);
      }
    },
    [leaveFor]
  );

  return { draft, setDraft, isRefused, editorRef, onBlur };
}
