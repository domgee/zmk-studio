import { useState } from "react";
import type { HoldTapOptions } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { useDevice } from "../device/DeviceContext";
import { MsField } from "../misc/MsField";
import { OptionControl } from "./OptionControl";
import type { PositionOption } from "./options";

const ROWS: { option: PositionOption; text?: string }[] = [
  {
    option: "holdMs",
    text: "How long a key is held before it gives its hold.",
  },
  { option: "mode" },
  {
    option: "quickTapMs",
    text: "A press within this time after a tap gives the tap again and keeps it down.",
  },
  {
    option: "priorIdleMs",
    text: "A press within this time after another typed key gives the tap.",
  },
  {
    option: "chordalHold",
    text: "A key on the same hand gives the tap at once. Thumb keys and combos are left out.",
  },
  {
    option: "speculativeHold",
    text: "Press a modifier hold at once and take it back when the key is a tap. The keyboard sends more to the computer while this is on.",
  },
  {
    option: "retroTapping",
    text: "A modifier or layer hold that is released without another key or touchpad use also gives its tap.",
  },
];

// Edit the options that every dual-function key uses unless its position has values of its own
export const TimingSection = () => {
  const {
    settingsInfo,
    holdTapSettings,
    optionsFailed,
    refreshOptions,
    changeOptions,
  } = useDevice();
  const [refusals, setRefusals] = useState(0);

  if (optionsFailed) {
    return (
      <div className="flex flex-col items-start gap-2 p-4 bg-base-300">
        <p>The options could not be read from the keyboard.</p>
        <button
          type="button"
          className="rounded bg-base-100 hover:bg-base-200 px-3 py-1"
          onClick={refreshOptions}
        >
          Read again
        </button>
      </div>
    );
  }

  const limits = settingsInfo?.limits;
  if (!limits || !holdTapSettings) {
    return (
      <p className="p-4 bg-base-300">
        The options are not read from the keyboard yet.
      </p>
    );
  }

  const { global } = holdTapSettings;
  const change = async (changes: Partial<HoldTapOptions>) => {
    const isDone = await changeOptions("global", (o) => ({ ...o, ...changes }));
    if (!isDone) {
      setRefusals((count) => count + 1);
    }
  };

  return (
    <div className="p-4 bg-base-300 overflow-auto">
      <section
        // Show the values of the keyboard again after a change that was not applied
        key={refusals}
        aria-label="Dual-function keys"
        className="flex flex-col gap-4 max-w-3xl"
      >
        <p>
          These options apply to every dual-function key. Select a key under
          Keys to give its position other values.
        </p>
        {ROWS.map(({ option, text }) => (
          <div key={option} className="flex flex-col gap-1">
            <OptionControl
              option={option}
              options={global}
              limits={limits}
              onChange={change}
            />
            {text && <p className="opacity-70">{text}</p>}
            {option === "speculativeHold" && (
              <div className="flex flex-col gap-1 pl-5">
                <MsField
                  label="Flow term"
                  value={global.flowMs}
                  min={0}
                  max={limits.holdTapFlowMaxMs}
                  onChange={(flowMs) => change({ flowMs })}
                />
                <p className="opacity-70">
                  Not within this time after the key before. It applies to every
                  key.
                </p>
              </div>
            )}
          </div>
        ))}
        <p>
          A hold that is not a modifier or a layer gives the tap when another
          key is pressed first.
        </p>
      </section>
    </div>
  );
};
