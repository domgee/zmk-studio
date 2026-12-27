import { useMemo, useState } from "react";
import type { KeyPhysicalAttrs } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  keyPhysicalAttrsToPositions,
  type RenderLayoutKey,
} from "../keyboard/layoutKeyPositions";
import { PhysicalLayout } from "../keyboard/PhysicalLayout";
import { DIGIT_COUNT, DIGIT_KEYS_TEXT } from "./model";
import { BUTTON_CLASS } from "./styles";

export interface DigitKeysPickerProps {
  layoutKeys: KeyPhysicalAttrs[];
  renderKey: RenderLayoutKey;
  // Called once with the keys of the digits 0 to 9 in that order
  onPicked: (positions: number[]) => void;
  onCancel: () => void;
}

// Pick the keys that show the digits of the battery percentage
export const DigitKeysPicker = ({
  layoutKeys,
  renderKey,
  onPicked,
  onCancel,
}: DigitKeysPickerProps) => {
  const [picked, setPicked] = useState<number[]>([]);
  const [isRepeated, setIsRepeated] = useState(false);

  const positions = useMemo(
    () =>
      keyPhysicalAttrsToPositions(layoutKeys, (index) => {
        const key = renderKey(index);
        const digit = picked.indexOf(index);

        return digit < 0
          ? key
          : {
              id: key.id,
              label: `Key ${index + 1}, digit ${digit}`,
              children: <span>{digit}</span>,
            };
      }),
    [layoutKeys, picked, renderKey]
  );

  const pick = (position: number) => {
    const isLast = position === picked.at(-1);
    const isOther = !isLast && picked.includes(position);
    setIsRepeated(isOther);

    if (isLast) {
      setPicked(picked.slice(0, -1));
    } else if (picked.length + 1 === DIGIT_COUNT && !isOther) {
      onPicked([...picked, position]);
    } else if (!isOther) {
      setPicked([...picked, position]);
    }
  };

  return (
    <section
      aria-label="Digit keys"
      className="flex flex-col min-w-0 min-h-0 h-full"
    >
      <div className="flex-1 grid content-center justify-center min-w-0 min-h-0 overflow-hidden">
        <PhysicalLayout
          positions={positions}
          zoom="auto"
          selectedPositions={picked}
          onPositionClicked={pick}
        />
      </div>
      <div className="flex flex-wrap items-center justify-center gap-x-6">
        <p>
          Click the keys for the digits 0 to 9, in that order. Click the last
          one again to take it back.
        </p>
        <p role="status">
          {isRepeated ? `${DIGIT_KEYS_TEXT} ` : ""}
          The next digit is {picked.length}.
        </p>
        <button type="button" className={BUTTON_CLASS} onClick={onCancel}>
          Cancel
        </button>
      </div>
    </section>
  );
};
