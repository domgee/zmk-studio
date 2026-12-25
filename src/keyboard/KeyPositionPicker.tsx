import { useMemo } from "react";
import type { KeyPhysicalAttrs } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  keyPhysicalAttrsToPositions,
  type RenderLayoutKey,
} from "./layoutKeyPositions";
import { PhysicalLayout } from "./PhysicalLayout";

export interface KeyPositionPickerProps {
  // The keys of the active layout. The array index is the key position
  layoutKeys: KeyPhysicalAttrs[];
  renderKey: RenderLayoutKey;
  value: number[];
  max: number;
  // Shown next to the number of selected keys
  note: string;
  onChange: (positions: number[]) => void;
}

// Pick a set of keys by clicking them on the keyboard's layout
export const KeyPositionPicker = ({
  layoutKeys,
  renderKey,
  value,
  max,
  note,
  onChange,
}: KeyPositionPickerProps) => {
  const positions = useMemo(
    () => keyPhysicalAttrsToPositions(layoutKeys, renderKey),
    [layoutKeys, renderKey]
  );

  const toggle = (position: number) => {
    if (value.includes(position)) {
      onChange(value.filter((p) => p !== position));
    } else if (value.length < max) {
      onChange([...value, position].sort((a, b) => a - b));
    }
  };

  return (
    <div className="flex flex-col min-w-0 min-h-0 h-full">
      <div className="flex-1 grid content-center justify-center min-w-0 min-h-0 overflow-hidden">
        <PhysicalLayout
          positions={positions}
          zoom="auto"
          selectedPositions={value}
          onPositionClicked={toggle}
        />
      </div>
      <p className="flex flex-wrap justify-center gap-x-6">
        <span>
          {value.length} of {max} keys
        </span>
        <span>{note}</span>
      </p>
    </div>
  );
};
