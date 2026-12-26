import { useEffect, useState } from "react";
import { clamp } from "./clamp";

export interface MsFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  isDisabled?: boolean;
  onChange: (value: number) => void;
}

// Take the number when the user leaves the field or presses Enter, so half a number is never used
export const MsField = ({
  label,
  value,
  min,
  max,
  isDisabled,
  onChange,
}: MsFieldProps) => {
  const [text, setText] = useState(value.toString());

  useEffect(() => setText(value.toString()), [value]);

  const commit = () => {
    const entered = Math.round(parseFloat(text));
    const accepted = Number.isNaN(entered) ? value : clamp(entered, min, max);

    setText(accepted.toString());
    if (accepted !== value) {
      onChange(accepted);
    }
  };

  return (
    <label>
      {label}{" "}
      <input
        type="number"
        className="w-20 h-8 px-1 rounded"
        min={min}
        max={max}
        disabled={isDisabled}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
      />{" "}
      ms
    </label>
  );
};
