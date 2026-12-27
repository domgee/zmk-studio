import {
  type PointerEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { KeyPhysicalAttrs } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  keyPhysicalAttrsToPositions,
  type RenderLayoutKey,
} from "../keyboard/layoutKeyPositions";
import { PhysicalLayout } from "../keyboard/PhysicalLayout";
import type { HexColor } from "../misc/color";
import { colorName, NO_COLOR, NO_COLOR_NAME } from "./model";

interface Stroke {
  positions: ReadonlySet<number>;
  color: number;
}

const PRIMARY_BUTTON = 0;

// Collect the keys the pointer passes while its button is down, and hand them over when it goes up anywhere or the window loses the focus
function useStroke(
  color: number,
  onPaint: (positions: ReadonlySet<number>, color: number) => void
) {
  const [stroke, setStrokeState] = useState<Stroke | undefined>();
  const latest = useRef(stroke);
  const stopListening = useRef<(() => void) | undefined>();

  const setStroke = useCallback((value: Stroke | undefined) => {
    latest.current = value;
    setStrokeState(value);
  }, []);

  const end = (isDone: boolean) => {
    stopListening.current?.();
    stopListening.current = undefined;

    const { current } = latest;
    setStroke(undefined);
    if (current && isDone) {
      onPaint(current.positions, current.color);
    }
  };

  useEffect(() => () => stopListening.current?.(), []);

  const start = (position: number, event: PointerEvent) => {
    // Control turns the click into one for a menu on macOS
    if (event.button !== PRIMARY_BUTTON || event.ctrlKey) {
      return;
    }

    // Finish a stroke whose end was never seen
    end(true);
    setStroke({ positions: new Set([position]), color });

    const onEnd = () => end(true);
    const onCancel = () => end(false);
    window.addEventListener("pointerup", onEnd);
    window.addEventListener("blur", onEnd);
    window.addEventListener("pointercancel", onCancel);
    stopListening.current = () => {
      window.removeEventListener("pointerup", onEnd);
      window.removeEventListener("blur", onEnd);
      window.removeEventListener("pointercancel", onCancel);
    };
  };

  const enter = (position: number, event: PointerEvent) => {
    const { current } = latest;
    if (!current) {
      return;
    }

    // The button went up where the app could not see it
    if (event.buttons === 0) {
      end(true);
      return;
    }

    setStroke({
      ...current,
      positions: new Set(current.positions).add(position),
    });
  };

  return { stroke, start, enter };
}

export interface LedLayoutProps {
  layoutKeys: KeyPhysicalAttrs[];
  renderKey: RenderLayoutKey;
  // One palette index or NO_COLOR for each key
  colors: readonly number[];
  palette: readonly HexColor[];
  // The colour to paint with
  color: number;
  onPaint: (positions: ReadonlySet<number>, color: number) => void;
}

// Show the colours of a layer, and paint its keys by click or drag
export const LedLayout = ({
  layoutKeys,
  renderKey,
  colors,
  palette,
  color,
  onPaint,
}: LedLayoutProps) => {
  const { stroke, start, enter } = useStroke(color, onPaint);

  const positions = useMemo(
    () =>
      keyPhysicalAttrsToPositions(layoutKeys, (index) => {
        const shown = stroke?.positions.has(index)
          ? stroke.color
          : colors[index] ?? NO_COLOR;
        const fill = palette[shown] ?? null;
        const key = renderKey(index);

        return {
          ...key,
          fill,
          label: `${key.label ?? `Key ${index + 1}`}, ${fill ? colorName(fill) : NO_COLOR_NAME}`,
        };
      }),
    [colors, layoutKeys, palette, renderKey, stroke]
  );

  return (
    <div className="grid content-center justify-center min-w-0 min-h-0 h-full overflow-hidden select-none">
      <PhysicalLayout
        positions={positions}
        zoom="auto"
        hoverZoom={false}
        onPositionPointerDown={start}
        onPositionPointerEnter={enter}
        onPositionClicked={(position, { detail }) => {
          // A key press has no pointer and gives a click without a count
          if (detail === 0) {
            onPaint(new Set([position]), color);
          }
        }}
      />
    </div>
  );
};
