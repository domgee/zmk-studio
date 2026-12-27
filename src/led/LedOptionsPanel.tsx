import { useEffect, useRef, useState } from "react";
import type {
  LedOptions,
  Limits,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { clamp } from "../misc/clamp";
import {
  parseTimeout,
  splitTimeout,
  type TimeUnit,
  timeoutRangeText,
} from "./model";

const START_TIMEOUT_S = 30;

interface TimeoutFieldProps {
  timeoutS: number;
  // Goes up with every change that was not applied
  refusals: number;
  limits: Limits;
  onChange: (timeoutS: number) => void;
}

// Take the time when the user leaves the fields, presses Enter or picks another unit
const TimeoutField = ({
  timeoutS,
  refusals,
  limits,
  onChange,
}: TimeoutFieldProps) => {
  const ref = useRef<HTMLDivElement>(null);
  const time = splitTimeout(timeoutS);
  const [text, setText] = useState(time.value.toString());
  const [unit, setUnit] = useState(time.unit);
  const [isRefused, setIsRefused] = useState(false);
  // Set from the first change of the fields until a valid time is taken
  const isEdited = useRef(false);

  // Show the time of the keyboard, but keep what the user typed since the last change
  useEffect(() => {
    if (isEdited.current) {
      return;
    }

    const time = splitTimeout(timeoutS);
    setText(time.value.toString());
    setUnit(time.unit);
    setIsRefused(false);
  }, [timeoutS, refusals]);

  const commit = (newUnit: TimeUnit) => {
    const entered = parseTimeout(text, newUnit, limits);

    setIsRefused(entered === undefined);
    if (entered === undefined) {
      return;
    }

    isEdited.current = false;
    if (entered !== timeoutS) {
      onChange(entered);
    }
  };

  return (
    <>
      <div
        ref={ref}
        className="flex items-center gap-1"
        onBlur={({ relatedTarget }) => {
          if (!ref.current?.contains(relatedTarget)) {
            commit(unit);
          }
        }}
      >
        After
        <input
          type="number"
          aria-label="Time without use"
          className="w-20 h-8 px-1 rounded"
          min={1}
          value={text}
          onChange={(e) => {
            isEdited.current = true;
            setText(e.target.value);
          }}
          onKeyDown={(e) => e.key === "Enter" && commit(unit)}
        />
        <select
          aria-label="Unit"
          className="h-8 rounded"
          value={unit}
          onChange={(e) => {
            const newUnit = e.target.value as TimeUnit;
            isEdited.current = true;
            setUnit(newUnit);
            commit(newUnit);
          }}
        >
          <option value="seconds">seconds</option>
          <option value="minutes">minutes</option>
        </select>
      </div>
      {isRefused && <p role="alert">{timeoutRangeText(limits)}</p>}
    </>
  );
};

export interface LedOptionsPanelProps {
  options: LedOptions;
  limits: Limits;
  // Give whether the change was applied
  onChange: (changes: Partial<LedOptions>) => Promise<boolean>;
}

// Set when the LEDs turn off
export const LedOptionsPanel = ({
  options: { timeoutS },
  limits,
  onChange,
}: LedOptionsPanelProps) => {
  const [refusals, setRefusals] = useState(0);

  const change = async (newTimeoutS: number) => {
    if (!(await onChange({ timeoutS: newTimeoutS }))) {
      setRefusals((count) => count + 1);
    }
  };

  return (
    <fieldset className="flex flex-col gap-1">
      <legend>Turning off</legend>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 min-h-8">
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            role="switch"
            checked={timeoutS > 0}
            onChange={(e) =>
              change(
                e.target.checked
                  ? clamp(
                      START_TIMEOUT_S,
                      limits.ledTimeoutMinS,
                      limits.ledTimeoutMaxS
                    )
                  : 0
              )
            }
          />
          Turn the LEDs off when the keyboard is not used
        </label>
        {timeoutS > 0 && (
          <TimeoutField
            timeoutS={timeoutS}
            refusals={refusals}
            limits={limits}
            onChange={change}
          />
        )}
      </div>
      <p className="opacity-70">
        The next key press or touchpad use turns them on again. Outside this
        section, the keyboard shows the colours while the LEDs are switched on
        and the effect key is set to layer colours.
      </p>
    </fieldset>
  );
};
