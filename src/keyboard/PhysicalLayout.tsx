import {
  CSSProperties,
  MouseEvent,
  PointerEvent,
  PropsWithChildren,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { HexColor } from "../misc/color";
import { Key } from "./Key";

export type KeyPosition = PropsWithChildren<{
  id: string;
  header?: string;
  corner?: string;
  label?: string;
  fill?: HexColor | null;
  width: number;
  height: number;
  x: number;
  y: number;
  r?: number;
  rx?: number;
  ry?: number;
}>;

export type LayoutZoom = number | "auto";

export function deserializeLayoutZoom(value: string): LayoutZoom {
  if (value === "auto") {
    return "auto";
  }
  return parseFloat(value) || "auto";
}

export type PositionPointerCallback = (
  position: number,
  event: PointerEvent
) => void;

interface PhysicalLayoutProps {
  positions: Array<KeyPosition>;
  selectedPosition?: number;
  selectedPositions?: number[];
  oneU?: number;
  // Enlarge the key under the pointer, which is on by default
  hoverZoom?: boolean;
  zoom?: LayoutZoom;
  onPositionClicked?: (position: number, event: MouseEvent) => void;
  onPositionPointerDown?: PositionPointerCallback;
  // Called for each key the pointer gets to, with or without a pressed button
  onPositionPointerEnter?: PositionPointerCallback;
}

interface PhysicalLayoutPositionLocation {
  x: number;
  y: number;
  r?: number;
  rx?: number;
  ry?: number;
}

function scalePosition(
  { x, y, r, rx, ry }: PhysicalLayoutPositionLocation,
  oneU: number,
): CSSProperties {
  let left = x * oneU;
  let top = y * oneU;
  let transformOrigin = undefined;
  let transform = undefined;
  const transformStyle = "preserve-3d";

  if (r) {
    // Use `??` so an explicit rotation origin of 0 is honored; `rx || x`
    // collapsed a legitimate 0 back to the key's own position, pivoting the
    // key around its own corner instead of the layout origin (#97).
    let transformX = ((rx ?? x) - x) * oneU;
    let transformY = ((ry ?? y) - y) * oneU;
    transformOrigin = `${transformX}px ${transformY}px`;
    transform = `rotate(${r}deg)`;
  }

  return {
    top,
    left,
    transformOrigin,
    transform,
    transformStyle,
  };
}

export const PhysicalLayout = ({
  positions,
  selectedPosition,
  selectedPositions,
  oneU = 48,
  hoverZoom = true,
  zoom,
  onPositionClicked,
  onPositionPointerDown,
  onPositionPointerEnter,
}: PhysicalLayoutProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(1);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;

    const parent = element.parentElement;
    if (!parent) return;

    const calculateScale = () => {
      if (zoom === "auto") {
        const padding = Math.min(window.innerWidth, window.innerHeight) * 0.05; // Padding when in auto mode
        const newScale = Math.min(
          parent.clientWidth / (element.clientWidth + 2 * padding),
          parent.clientHeight / (element.clientHeight + 2 * padding),
        );
        setScale(newScale);
      } else {
        setScale(zoom || 1);
      }
    };

    calculateScale(); // Initial calculation

    const resizeObserver = new ResizeObserver(() => {
      calculateScale();
    });

    resizeObserver.observe(element);
    resizeObserver.observe(parent);

    return () => {
      resizeObserver.disconnect();
    };
  }, [zoom]);

  // TODO: Add a bit of padding for rotation when supported
  let rightMost = positions
    .map((k) => k.x + k.width)
    .reduce((a, b) => Math.max(a, b), 0);
  let bottomMost = positions
    .map((k) => k.y + k.height)
    .reduce((a, b) => Math.max(a, b), 0);

  const positionItems = positions.map((p, idx) => (
    <div className="absolute hover:z-10" style={scalePosition(p, oneU)}>
      <div
        key={p.id}
        onClick={(e) => onPositionClicked?.(idx, e)}
        onPointerDown={(e) => onPositionPointerDown?.(idx, e)}
        onPointerEnter={(e) => onPositionPointerEnter?.(idx, e)}
      >
        <Key
          oneU={oneU}
          selected={
            idx === selectedPosition || selectedPositions?.includes(idx)
          }
          pressed={selectedPositions?.includes(idx)}
          hoverZoom={hoverZoom}
          {...p}
        />
      </div>
    </div>
  ));

  return (
    <div
      className="relative"
      style={{
        height: bottomMost * oneU + "px",
        width: rightMost * oneU + "px",
        transform: `scale(${scale})`,
        transformStyle: "preserve-3d",
      }}
      ref={ref}
    >
      {positionItems}
    </div>
  );
};
