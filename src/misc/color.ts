// A colour as "#rrggbb"
export type HexColor = string;

const HEX_COLOR = /^#?([0-9a-f]{6})$/i;

const toLinear = (channel: number) => {
  const value = channel / 255;
  return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
};

export const toChannels = (color: HexColor): number[] =>
  [1, 3, 5].map((start) => parseInt(color.slice(start, start + 2), 16));

export const fromChannels = (channels: Iterable<number>): HexColor =>
  `#${[...channels].map((c) => c.toString(16).padStart(2, "0")).join("")}`;

// Read a colour the user typed, or get undefined when it is none
export function parseHexColor(text: string): HexColor | undefined {
  const digits = HEX_COLOR.exec(text.trim())?.[1];
  return digits && `#${digits.toLowerCase()}`;
}

// Get black or white, whichever has the higher contrast on the colour
export function readableOn(color: HexColor): HexColor {
  const [red, green, blue] = toChannels(color).map(toLinear);
  const luminance = 0.2126 * red + 0.7152 * green + 0.0722 * blue;

  return (luminance + 0.05) ** 2 > 1.05 * 0.05 ? "#000000" : "#ffffff";
}
