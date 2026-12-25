import type { KeyPhysicalAttrs } from "@zmkfirmware/zmk-studio-ts-client/keymap";

// Leave room between the keys, in the same hundredths of a key unit as the layout
const KEY_GAP = 10;

interface Point {
  x: number;
  y: number;
}

// Turn a point around the rotation origin of its key
function rotate({ x, y }: Point, { r, rx, ry }: KeyPhysicalAttrs): Point {
  const angle = ((r / 100) * Math.PI) / 180;
  const [dx, dy] = [x - rx, y - ry];

  return {
    x: rx + dx * Math.cos(angle) - dy * Math.sin(angle),
    y: ry + dx * Math.sin(angle) + dy * Math.cos(angle),
  };
}

const corners = (key: KeyPhysicalAttrs): Point[] =>
  [
    { x: key.x, y: key.y },
    { x: key.x + key.width, y: key.y },
    { x: key.x, y: key.y + key.height },
    { x: key.x + key.width, y: key.y + key.height },
  ].map((corner) => rotate(corner, key));

export interface KeysPictureProps {
  layoutKeys: KeyPhysicalAttrs[];
  selected: number[];
}

// Draw a small keyboard with some of its keys marked
export const KeysPicture = ({ layoutKeys, selected }: KeysPictureProps) => {
  const points = layoutKeys.flatMap(corners);
  const left = Math.min(...points.map(({ x }) => x));
  const top = Math.min(...points.map(({ y }) => y));
  const width = Math.max(...points.map(({ x }) => x)) - left;
  const height = Math.max(...points.map(({ y }) => y)) - top;

  if (points.length === 0) {
    return null;
  }

  return (
    <svg
      aria-hidden
      className="w-full max-h-20"
      viewBox={`${left} ${top} ${width} ${height}`}
    >
      {layoutKeys.map((key, i) => (
        <rect
          key={i}
          x={key.x}
          y={key.y}
          width={key.width - KEY_GAP}
          height={key.height - KEY_GAP}
          rx={KEY_GAP}
          transform={`rotate(${key.r / 100} ${key.rx} ${key.ry})`}
          className={
            selected.includes(i) ? "fill-accent" : "fill-current opacity-20"
          }
        />
      ))}
    </svg>
  );
};
