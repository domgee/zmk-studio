import type { KeyPhysicalAttrs } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { LedOptions } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { KeysPicture } from "../combos/KeysPicture";
import type { HexColor } from "../misc/color";
import { ColorChoice } from "./ColorChoice";
import { DIGIT_COUNT } from "./model";
import { BUTTON_CLASS } from "./styles";

const COLOR_ROWS = [
  { option: "tensColor", label: "Tens" },
  { option: "onesColor", label: "Ones" },
  { option: "bothColor", label: "Two equal digits" },
  { option: "backgroundColor", label: "Other keys", noneLabel: "Off" },
] as const;

export interface BatteryKeyPanelProps {
  options: LedOptions;
  palette: readonly HexColor[];
  layoutKeys: KeyPhysicalAttrs[];
  isPicking: boolean;
  onPickDigits: () => void;
  onChange: (changes: Partial<LedOptions>) => void;
}

// Set the colours and the digit keys of the battery percentage
export const BatteryKeyPanel = ({
  options,
  palette,
  layoutKeys,
  isPicking,
  onPickDigits,
  onChange,
}: BatteryKeyPanelProps) => (
  <fieldset className="flex flex-col gap-2">
    <legend>Battery Percentage key</legend>
    <p className="opacity-70">
      A Battery Percentage key shows the level as two digits while it is held.
      Place it under Keys.
    </p>
    <div className="flex flex-wrap gap-x-8 gap-y-2">
      <div className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2">
        {COLOR_ROWS.map(({ option, label, ...none }) => (
          <div key={option} className="contents">
            <span aria-hidden>{label}</span>
            <ColorChoice
              label={label}
              palette={palette}
              value={options[option]}
              onChange={(color) => onChange({ [option]: color })}
              {...none}
            />
          </div>
        ))}
      </div>
      <div className="flex flex-col items-center gap-2 w-56">
        <KeysPicture
          layoutKeys={layoutKeys}
          selected={options.digitPositions}
        />
        <button
          type="button"
          className={BUTTON_CLASS}
          disabled={isPicking || layoutKeys.length < DIGIT_COUNT}
          onClick={onPickDigits}
        >
          Choose the digit keys
        </button>
      </div>
    </div>
  </fieldset>
);
