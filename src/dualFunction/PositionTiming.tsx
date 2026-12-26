import { useState } from "react";
import type { HoldTapOptions } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { useDevice } from "../device/DeviceContext";
import { OPTION_TITLES, OptionControl } from "./OptionControl";
import {
  hasOwnValue,
  POSITION_OPTIONS,
  type PositionOption,
  USE_GLOBAL,
} from "./options";

export interface PositionTimingProps {
  position: number;
}

// Let a key position differ from the global options, on every layer
export const PositionTiming = ({ position }: PositionTimingProps) => {
  const { settingsInfo, holdTapSettings, changeOptions } = useDevice();
  const [refusals, setRefusals] = useState(0);

  const limits = settingsInfo?.limits;
  if (!limits || !holdTapSettings) {
    return null;
  }

  const { global, positions } = holdTapSettings;
  const own = positions.get(position);

  const change = async (changes: Partial<HoldTapOptions>) => {
    const isDone = await changeOptions(position, (o) => ({ ...o, ...changes }));
    if (!isDone) {
      setRefusals((count) => count + 1);
    }
  };

  const setOwn = (option: PositionOption, isOwn: boolean) =>
    change({ [option]: (isOwn ? global : USE_GLOBAL)[option] });

  return (
    <fieldset key={refusals} className="flex flex-col gap-1">
      <legend>Timing for this key position (all layers)</legend>
      <div className="grid grid-cols-[repeat(auto-fit,minmax(24rem,1fr))] gap-x-6 gap-y-1">
        {POSITION_OPTIONS.map((option) => {
          const isOwn = hasOwnValue(own, option);

          return (
            <div
              key={option}
              role="group"
              aria-label={OPTION_TITLES[option]}
              className="flex items-center gap-4 min-h-8"
            >
              <label className="flex items-center gap-1 text-nowrap">
                <input
                  type="checkbox"
                  checked={isOwn}
                  onChange={(e) => setOwn(option, e.target.checked)}
                />
                Own value
              </label>
              <div className={isOwn ? "" : "opacity-50"}>
                <OptionControl
                  option={option}
                  options={isOwn && own ? own : global}
                  limits={limits}
                  isShort
                  isDisabled={!isOwn}
                  onChange={change}
                />
              </div>
            </div>
          );
        })}
      </div>
      <p>Chordal Hold never applies to thumb keys.</p>
    </fieldset>
  );
};
