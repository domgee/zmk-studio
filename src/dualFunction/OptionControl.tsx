import { useId } from "react";
import {
  type HoldTapOptions,
  HoldTapMode,
  HoldTapSwitch,
  type Limits,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { clamp } from "../misc/clamp";
import { MsField } from "../misc/MsField";
import { maxMsOf, type PositionOption } from "./options";

const START_MS = 150;

const MODES = [
  {
    mode: HoldTapMode.HOLD_TAP_MODE_PERMISSIVE,
    name: "Permissive",
    text: "hold when the other key is pressed and released while this key is down",
  },
  {
    mode: HoldTapMode.HOLD_TAP_MODE_HOLD_ON_OTHER_KEY,
    name: "Hold on other key press",
    text: "hold as soon as another key is pressed",
  },
  {
    mode: HoldTapMode.HOLD_TAP_MODE_TIMEOUT_ONLY,
    name: "Timeout only",
    text: "hold only after the hold time",
  },
];

export const OPTION_TITLES: Record<PositionOption, string> = {
  mode: "When another key is pressed",
  holdMs: "Hold time",
  quickTapMs: "Quick tap",
  priorIdleMs: "Pause in typing",
  chordalHold: "Chordal Hold",
  speculativeHold: "Speculative Hold",
  retroTapping: "Retro Tapping",
};

export interface OptionControlProps {
  option: PositionOption;
  // The values in use, never the marks for the global ones
  options: HoldTapOptions;
  limits: Limits;
  // Leave out the explanation of the decision modes
  isShort?: boolean;
  isDisabled?: boolean;
  onChange: (changes: Partial<HoldTapOptions>) => void;
}

// Show one option of the dual-function keys and let the user change it
export const OptionControl = ({
  option,
  options,
  limits,
  isShort,
  isDisabled,
  onChange,
}: OptionControlProps) => {
  const groupName = useId();
  const title = OPTION_TITLES[option];

  const renderSwitch = (
    isOn: boolean,
    toChanges: (on: boolean) => Partial<HoldTapOptions>
  ) => (
    <label className="flex items-center gap-1">
      <input
        type="checkbox"
        role="switch"
        checked={isOn}
        disabled={isDisabled}
        onChange={(e) => onChange(toChanges(e.target.checked))}
      />
      {title}
    </label>
  );

  switch (option) {
    case "mode":
      return isShort ? (
        <label>
          {title}{" "}
          <select
            className="h-8 rounded"
            value={options.mode}
            disabled={isDisabled}
            onChange={(e) => onChange({ mode: parseInt(e.target.value) })}
          >
            {MODES.map(({ mode, name }) => (
              <option key={mode} value={mode}>
                {name}
              </option>
            ))}
          </select>
        </label>
      ) : (
        <fieldset className="flex flex-col gap-1">
          <legend>{title}</legend>
          {MODES.map(({ mode, name, text }) => (
            <label key={mode} className="flex items-baseline gap-1">
              <input
                type="radio"
                name={groupName}
                checked={options.mode === mode}
                disabled={isDisabled}
                onChange={() => onChange({ mode })}
              />
              {name}: {text}
            </label>
          ))}
        </fieldset>
      );

    case "holdMs":
      return (
        <MsField
          label={title}
          value={options.holdMs}
          min={limits.holdTapHoldMinMs}
          max={limits.holdTapHoldMaxMs}
          isDisabled={isDisabled}
          onChange={(holdMs) => onChange({ holdMs })}
        />
      );

    case "quickTapMs":
    case "priorIdleMs": {
      const max = maxMsOf(option, limits);
      const value = options[option];

      return (
        <div className="flex flex-wrap items-center gap-x-4">
          {renderSwitch(value > 0, (on) => ({
            [option]: on ? clamp(START_MS, 0, max) : 0,
          }))}
          {value > 0 && (
            <MsField
              label="Within"
              value={value}
              min={1}
              max={max}
              isDisabled={isDisabled}
              onChange={(ms) => onChange({ [option]: ms })}
            />
          )}
        </div>
      );
    }

    default:
      return renderSwitch(
        options[option] === HoldTapSwitch.HOLD_TAP_SWITCH_ON,
        (on) => ({
          [option]: on
            ? HoldTapSwitch.HOLD_TAP_SWITCH_ON
            : HoldTapSwitch.HOLD_TAP_SWITCH_OFF,
        })
      );
  }
};
