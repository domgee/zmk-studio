import {
  type HoldTapOptions,
  HoldTapMode,
  HoldTapSwitch,
  type Limits,
  type Slot,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";

// Stands in the record of a key position for the global time
export const MS_USE_GLOBAL = 0xffff;

// The options a key position can have a value of its own for
export type PositionOption = Exclude<keyof HoldTapOptions, "flowMs">;

export const USE_GLOBAL: HoldTapOptions = {
  mode: HoldTapMode.HOLD_TAP_MODE_USE_GLOBAL,
  chordalHold: HoldTapSwitch.HOLD_TAP_SWITCH_USE_GLOBAL,
  speculativeHold: HoldTapSwitch.HOLD_TAP_SWITCH_USE_GLOBAL,
  retroTapping: HoldTapSwitch.HOLD_TAP_SWITCH_USE_GLOBAL,
  holdMs: MS_USE_GLOBAL,
  quickTapMs: MS_USE_GLOBAL,
  priorIdleMs: MS_USE_GLOBAL,
  // The keyboard has only a global flow term
  flowMs: 0,
};

export const POSITION_OPTIONS: PositionOption[] = [
  "mode",
  "holdMs",
  "quickTapMs",
  "priorIdleMs",
  "chordalHold",
  "speculativeHold",
  "retroTapping",
];

export const hasOwnValue = (
  options: HoldTapOptions | undefined,
  option: PositionOption
) => !!options && options[option] !== USE_GLOBAL[option];

// The options of the keyboard, with the key positions that have a value of their own
export interface HoldTapSettings {
  global: HoldTapOptions;
  positions: ReadonlyMap<number, HoldTapOptions>;
}

export type OptionsTarget = "global" | number;

export type OptionsUpdate = (options: HoldTapOptions) => HoldTapOptions;

export function toHoldTapSettings(
  global: Slot[],
  positions: Slot[]
): HoldTapSettings | undefined {
  const [record] = global;

  return (
    record?.holdTapOptions && {
      global: record.holdTapOptions,
      positions: new Map(
        positions.flatMap(({ slot, holdTapOptions }) =>
          holdTapOptions ? [[slot, holdTapOptions]] : []
        )
      ),
    }
  );
}

export const getOptions = (
  { global, positions }: HoldTapSettings,
  target: OptionsTarget
): HoldTapOptions | undefined =>
  target === "global" ? global : positions.get(target);

export function withOptions(
  settings: HoldTapSettings,
  target: OptionsTarget,
  options: HoldTapOptions | undefined
): HoldTapSettings {
  if (target === "global") {
    return options ? { ...settings, global: options } : settings;
  }

  const positions = new Map(settings.positions);
  if (options) {
    positions.set(target, options);
  } else {
    positions.delete(target);
  }

  return { ...settings, positions };
}

// Get the changed options, or undefined for a key position that has no value of its own left
export function updateOptions(
  settings: HoldTapSettings,
  target: OptionsTarget,
  update: OptionsUpdate
): HoldTapOptions | undefined {
  if (target === "global") {
    return update(settings.global);
  }

  const next = update(settings.positions.get(target) ?? USE_GLOBAL);
  return POSITION_OPTIONS.some((o) => hasOwnValue(next, o)) ? next : undefined;
}

export const maxMsOf = (
  option: "quickTapMs" | "priorIdleMs",
  limits: Limits
) =>
  option === "quickTapMs"
    ? limits.holdTapQuickTapMaxMs
    : limits.holdTapPriorIdleMaxMs;

export const OPTIONS_UNREAD_TEXT =
  "The options of the dual-function keys could not be read from the keyboard. Choose Read again under Dual-function keys.";

export function writeOptionsErrorText(
  status: WriteSlotResponse | undefined
): string {
  switch (status) {
    case WriteSlotResponse.WRITE_ERR_INVALID_TIMING:
      return "The keyboard refused these times.";
    case WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS:
      return "The keyboard refused these options.";
    default:
      return "The keyboard could not change the options. Try again.";
  }
}
