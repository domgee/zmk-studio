import { describe, expect, it } from "vitest";
import { fromChannels, parseHexColor, readableOn, toChannels } from "./color";

describe("colours", () => {
  it("convert between channels and text", () => {
    expect(fromChannels([0, 10, 255])).toBe("#000aff");
    expect(toChannels("#000aff")).toEqual([0, 10, 255]);
  });

  it.each([
    ["#00AAff", "#00aaff"],
    [" 00aaff ", "#00aaff"],
    ["#0af", undefined],
    ["#00aaffcc", undefined],
    ["blue", undefined],
    ["", undefined],
  ])("read %j as %s", (text, color) => {
    expect(parseHexColor(text)).toBe(color);
  });

  it.each([
    ["#000000", "#ffffff"],
    ["#0000ff", "#ffffff"],
    ["#404040", "#ffffff"],
    ["#ffc800", "#000000"],
    ["#00ff00", "#000000"],
    ["#ffffff", "#000000"],
  ])("have readable text on %s in %s", (color, text) => {
    expect(readableOn(color)).toBe(text);
  });
});
