import {
  FeatureId,
  type LedOptions,
  type Limits,
  type Slot,
  type WriteSlotRequest,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { fromChannels, type HexColor, toChannels } from "../misc/color";

// Stands for a key without a colour, and for a battery background that is off
export const NO_COLOR = 255;
export const DIGIT_COUNT = 10;

const CHANNELS = 3;
const SECONDS_PER_MINUTE = 60;

export interface LedSettings {
  // One palette index or NO_COLOR for each key, by layer id
  colors: ReadonlyMap<number, readonly number[]>;
  palette: readonly HexColor[];
  options: LedOptions;
}

// What the keyboard takes in one write
export type LedPart =
  | { kind: "colors"; layerId: number }
  | { kind: "palette" }
  | { kind: "options" };

// A change is worked out when its write runs, so it adds to the changes before it
export interface LedChange {
  part: LedPart;
  // The layers it reads or changes
  layerIds: number[];
  apply: (settings: LedSettings) => LedSettings;
}

// What the records must fit
export interface LedSizes {
  keyCount: number;
  paletteSize: number;
}

// Get the settings, or undefined when a record is missing or does not fit the keyboard
export function toLedSettings(
  colors: Slot[],
  palette: Slot[],
  options: Slot[],
  { keyCount, paletteSize }: LedSizes
): LedSettings | undefined {
  const rgb = palette[0]?.ledPalette?.rgb;
  const ledOptions = options[0]?.ledOptions;
  const hasOtherKeys = colors.some(
    ({ ledLayerColors }) => ledLayerColors?.colors.length !== keyCount
  );
  if (
    hasOtherKeys ||
    rgb?.length !== paletteSize * CHANNELS ||
    ledOptions?.digitPositions.length !== DIGIT_COUNT
  ) {
    return undefined;
  }

  return {
    colors: new Map(
      colors.flatMap(({ slot, ledLayerColors }) =>
        ledLayerColors ? [[slot, [...ledLayerColors.colors]]] : []
      )
    ),
    palette: Array.from({ length: rgb.length / CHANNELS }, (_, i) =>
      fromChannels(rgb.slice(i * CHANNELS, (i + 1) * CHANNELS))
    ),
    options: ledOptions,
  };
}

// Get the content of a part, or undefined for a layer the keyboard gave no colours for
export function partOf(
  { colors, palette, options }: LedSettings,
  part: LedPart
) {
  switch (part.kind) {
    case "colors":
      return colors.get(part.layerId);
    case "palette":
      return palette;
    case "options":
      return options;
  }
}

export const isSamePart = (a: LedSettings, b: LedSettings, part: LedPart) =>
  JSON.stringify(partOf(a, part)) === JSON.stringify(partOf(b, part));

const withColors = (
  settings: LedSettings,
  layerId: number,
  colors: readonly number[] | undefined
): LedSettings =>
  colors
    ? { ...settings, colors: new Map(settings.colors).set(layerId, colors) }
    : settings;

// Take one part from other settings and keep the rest
export function takePart(
  settings: LedSettings,
  from: LedSettings,
  part: LedPart
): LedSettings {
  switch (part.kind) {
    case "colors":
      return withColors(settings, part.layerId, from.colors.get(part.layerId));
    case "palette":
      return { ...settings, palette: from.palette };
    case "options":
      return { ...settings, options: from.options };
  }
}

export function toWriteRequest(
  { colors, palette, options }: LedSettings,
  part: LedPart
): WriteSlotRequest {
  switch (part.kind) {
    case "colors":
      return {
        feature: FeatureId.FEATURE_LED_COLORS,
        slot: part.layerId,
        ledLayerColors: {
          colors: Uint8Array.from(colors.get(part.layerId) ?? []),
        },
      };
    case "palette":
      return {
        feature: FeatureId.FEATURE_LED_PALETTE,
        slot: 0,
        ledPalette: { rgb: Uint8Array.from(palette.flatMap(toChannels)) },
      };
    case "options":
      return {
        feature: FeatureId.FEATURE_LED_OPTIONS,
        slot: 0,
        ledOptions: options,
      };
  }
}

const changeColors = (
  layerId: number,
  update: (
    colors: readonly number[],
    settings: LedSettings
  ) => readonly number[] | undefined,
  layerIds = [layerId]
): LedChange => ({
  part: { kind: "colors", layerId },
  layerIds,
  apply: (settings) => {
    const colors = settings.colors.get(layerId);
    return withColors(settings, layerId, colors && update(colors, settings));
  },
});

export const paintKeys = (
  layerId: number,
  positions: ReadonlySet<number>,
  color: number
): LedChange =>
  changeColors(layerId, (colors) =>
    colors.map((old, position) => (positions.has(position) ? color : old))
  );

export const fillLayer = (layerId: number, color: number): LedChange =>
  changeColors(layerId, (colors) => colors.map(() => color));

export const clearLayer = (layerId: number): LedChange =>
  fillLayer(layerId, NO_COLOR);

export const copyLayer = (fromId: number, toId: number): LedChange =>
  changeColors(toId, (_, settings) => settings.colors.get(fromId), [
    fromId,
    toId,
  ]);

export const changePaletteColor = (
  index: number,
  color: HexColor
): LedChange => ({
  part: { kind: "palette" },
  layerIds: [],
  apply: (settings) => ({
    ...settings,
    palette: settings.palette.map((old, i) => (i === index ? color : old)),
  }),
});

export const changeLedOptions = (changes: Partial<LedOptions>): LedChange => ({
  part: { kind: "options" },
  layerIds: [],
  apply: (settings) => ({
    ...settings,
    options: { ...settings.options, ...changes },
  }),
});

export type TimeUnit = "seconds" | "minutes";

// Get a time in the larger unit when it is a whole number there
export const splitTimeout = (
  timeoutS: number
): { value: number; unit: TimeUnit } =>
  timeoutS > 0 && timeoutS % SECONDS_PER_MINUTE === 0
    ? { value: timeoutS / SECONDS_PER_MINUTE, unit: "minutes" }
    : { value: timeoutS, unit: "seconds" };

// Get the seconds of what the user entered, or undefined when the keyboard does not take them
export function parseTimeout(
  text: string,
  unit: TimeUnit,
  { ledTimeoutMinS, ledTimeoutMaxS }: Limits
): number | undefined {
  const seconds = Math.round(
    parseFloat(text) * (unit === "minutes" ? SECONDS_PER_MINUTE : 1)
  );

  return seconds >= ledTimeoutMinS && seconds <= ledTimeoutMaxS
    ? seconds
    : undefined;
}

const timeText = (timeoutS: number) => {
  const { value, unit } = splitTimeout(timeoutS);
  return `${value} ${unit}`;
};

export const timeoutRangeText = ({ ledTimeoutMinS, ledTimeoutMaxS }: Limits) =>
  `The time must be between ${timeText(ledTimeoutMinS)} and ${timeText(ledTimeoutMaxS)}.`;

const COLOR_NAMES: Partial<Record<HexColor, string>> = {
  "#000000": "Black",
  "#ffffff": "White",
  "#ff0000": "Red",
  "#ff6000": "Orange",
  "#ffc800": "Yellow",
  "#80ff00": "Lime",
  "#00ff00": "Green",
  "#00ff80": "Mint",
  "#00ffff": "Cyan",
  "#0080ff": "Sky blue",
  "#0000ff": "Blue",
  "#8000ff": "Violet",
  "#ff00ff": "Magenta",
  "#ff0080": "Pink",
  "#ffa040": "Warm white",
  "#404040": "Grey",
};

// Name the colours the keyboard starts with, and give the value of any other
export const colorName = (color: HexColor) =>
  COLOR_NAMES[color] ?? color.toUpperCase();

export const NO_COLOR_NAME = "No colour";

export const LED_UNREAD_TEXT =
  "The LED settings could not be read from the keyboard.";
export const LED_NOT_READ_YET_TEXT =
  "The LED settings are not read from the keyboard yet.";
export const DIGIT_KEYS_TEXT = "Pick ten different keys.";

export const HEX_COLOR_TEXT = "Enter a colour like #FF8000.";

const COLORS_REFUSED_TEXT = "The keyboard refused the colours.";

export function writeLedErrorText(
  status: WriteSlotResponse | undefined,
  { kind }: LedPart,
  limits: Limits | undefined
): string {
  if (kind === "options") {
    if (status === WriteSlotResponse.WRITE_ERR_INVALID_TIMING && limits) {
      return timeoutRangeText(limits);
    }

    if (status === WriteSlotResponse.WRITE_ERR_INVALID_KEYS) {
      return DIGIT_KEYS_TEXT;
    }
  }

  switch (status) {
    case WriteSlotResponse.WRITE_ERR_INVALID_KEYS:
    case WriteSlotResponse.WRITE_ERR_INVALID_LAYERS:
    case WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS:
      return COLORS_REFUSED_TEXT;
    default:
      return "The keyboard could not change the LED settings. Try again.";
  }
}
