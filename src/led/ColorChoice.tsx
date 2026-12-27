import { useId } from "react";
import type { HexColor } from "../misc/color";
import { colorName, NO_COLOR } from "./model";

// Outline the chosen colour, and put a ring inside the outline on the one with the keyboard focus
const STATE_CLASS =
  "peer-checked:outline peer-checked:outline-2 peer-checked:outline-offset-4 peer-checked:outline-primary peer-focus-visible:ring-4 peer-focus-visible:ring-accent";

export interface ColorChoiceProps {
  label: string;
  palette: readonly HexColor[];
  // A palette index or NO_COLOR
  value: number;
  // Names the choice without a colour. Leave it out when there must be one
  noneLabel?: string;
  onChange: (color: number) => void;
}

// Pick one of the palette's colours
export const ColorChoice = ({
  label,
  palette,
  value,
  noneLabel,
  onChange,
}: ColorChoiceProps) => {
  const groupName = useId();

  const renderInput = (color: number, name: string) => (
    <input
      type="radio"
      className="peer sr-only"
      name={groupName}
      aria-label={name}
      checked={value === color}
      onChange={() => onChange(color)}
    />
  );

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex flex-wrap items-center gap-3"
    >
      {palette.map((color, index) => (
        <label
          key={index}
          title={colorName(color)}
          className="relative cursor-pointer"
        >
          {renderInput(index, colorName(color))}
          <span
            aria-hidden
            className={`block size-7 rounded border border-solid border-gray-400 ${STATE_CLASS}`}
            style={{ backgroundColor: color }}
          />
        </label>
      ))}
      {noneLabel && (
        <label className="relative cursor-pointer">
          {renderInput(NO_COLOR, noneLabel)}
          <span
            aria-hidden
            className={`flex items-center h-7 px-2 rounded border-2 border-dashed border-gray-400 ${STATE_CLASS}`}
          >
            {noneLabel}
          </span>
        </label>
      )}
    </div>
  );
};
