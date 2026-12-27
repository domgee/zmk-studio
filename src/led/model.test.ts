import { beforeEach, describe, expect, it } from "vitest";
import {
  FeatureId,
  type Limits,
  type Slot,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { defaultLedOptions, infoWithLed } from "../test/fakeKeyboard";
import {
  changeLedOptions,
  changePaletteColor,
  clearLayer,
  colorName,
  copyLayer,
  fillLayer,
  isSamePart,
  type LedPart,
  type LedSettings,
  paintKeys,
  parseTimeout,
  splitTimeout,
  takePart,
  timeoutRangeText,
  toLedSettings,
  toWriteRequest,
  writeLedErrorText,
} from "./model";

const limits: Limits = infoWithLed().limits!;
const options = defaultLedOptions();
const colorsOf = (layerId: number): LedPart => ({ kind: "colors", layerId });

let settings: LedSettings;

beforeEach(() => {
  settings = {
    colors: new Map([
      [0, [1, 255, 2]],
      [4, [255, 255, 255]],
    ]),
    palette: ["#000000", "#ff0000", "#0000ff"],
    options,
  };
});

describe("the LED settings", () => {
  it("are read from the records and written back the same", () => {
    const ledLayerColors = { colors: Uint8Array.of(1, 255, 2) };
    const ledPalette = { rgb: Uint8Array.of(0, 0, 0, 255, 96, 0) };

    const read = toLedSettings(
      [{ slot: 4, ledLayerColors }],
      [{ slot: 0, ledPalette }],
      [{ slot: 0, ledOptions: options }],
      { keyCount: 3, paletteSize: 2 }
    )!;

    expect(read).toEqual({
      colors: new Map([[4, [1, 255, 2]]]),
      palette: ["#000000", "#ff6000"],
      options,
    });
    expect(
      [
        colorsOf(4),
        { kind: "palette" } as const,
        { kind: "options" } as const,
      ].map((part) => toWriteRequest(read, part))
    ).toEqual([
      { feature: FeatureId.FEATURE_LED_COLORS, slot: 4, ledLayerColors },
      { feature: FeatureId.FEATURE_LED_PALETTE, slot: 0, ledPalette },
      { feature: FeatureId.FEATURE_LED_OPTIONS, slot: 0, ledOptions: options },
    ]);
  });

  const ledLayerColors = { colors: Uint8Array.of(1, 255, 2) };
  const ledPalette = { rgb: Uint8Array.of(0, 0, 0, 255, 96, 0) };
  const digitPositions = options.digitPositions.slice(1);
  const complete = {
    colors: [{ slot: 4, ledLayerColors }] as Slot[],
    palette: [{ slot: 0, ledPalette }] as Slot[],
    options: [{ slot: 0, ledOptions: options }] as Slot[],
    keyCount: 3,
    paletteSize: 2,
  };

  it.each([
    ["without a palette", { palette: [] }],
    ["without options", { options: [] }],
    ["with a layer that has too many keys", { keyCount: 2 }],
    ["with a layer that has too few keys", { keyCount: 4 }],
    ["with too many palette colours", { paletteSize: 1 }],
    ["with too few palette colours", { paletteSize: 3 }],
    [
      "with nine digit keys",
      { options: [{ slot: 0, ledOptions: { ...options, digitPositions } }] },
    ],
  ])("are missing %s", (_, changes) => {
    const read = (records: typeof complete) =>
      toLedSettings(records.colors, records.palette, records.options, records);

    expect(read(complete)).toBeDefined();
    expect(read({ ...complete, ...changes })).toBeUndefined();
  });

  it("take over one part and keep the rest", () => {
    const next = fillLayer(0, 1).apply(
      changePaletteColor(1, "#123456").apply(settings)
    );

    const result = takePart(settings, next, colorsOf(0));

    expect(result.colors.get(0)).toEqual([1, 1, 1]);
    expect(result.palette).toEqual(settings.palette);
    expect(isSamePart(settings, result, colorsOf(0))).toBe(false);
    expect(isSamePart(settings, result, colorsOf(4))).toBe(true);
  });
});

describe("a change of the colours", () => {
  it.each([
    ["paints keys", paintKeys(0, new Set([1, 2]), 0), [1, 0, 0]],
    ["takes a colour away", paintKeys(0, new Set([0]), 255), [255, 255, 2]],
    [
      "ignores keys the layer lacks",
      paintKeys(0, new Set([9]), 0),
      [1, 255, 2],
    ],
    ["fills a layer", fillLayer(0, 2), [2, 2, 2]],
    ["clears a layer", clearLayer(0), [255, 255, 255]],
    ["copies a layer", copyLayer(4, 0), [255, 255, 255]],
  ])("%s", (_, change, colors) => {
    expect(change.part).toEqual(colorsOf(0));

    const result = change.apply(settings);
    expect(result.colors.get(0)).toEqual(colors);
    expect(result.colors.get(4)).toEqual([255, 255, 255]);
  });

  it("copies the colours the other layer has when it runs", () => {
    const copy = copyLayer(0, 4);

    const result = copy.apply(fillLayer(0, 2).apply(settings));

    expect(result.colors.get(4)).toEqual([2, 2, 2]);
  });

  it("does nothing to a layer without known colours", () => {
    expect(fillLayer(9, 1).apply(settings)).toEqual(settings);
    expect(copyLayer(9, 0).apply(settings)).toEqual(settings);
  });

  it("keeps the other colours of the palette and the other options", () => {
    expect(changePaletteColor(1, "#123456").apply(settings).palette).toEqual([
      "#000000",
      "#123456",
      "#0000ff",
    ]);
    expect(changeLedOptions({ tensColor: 1 }).apply(settings).options).toEqual({
      ...options,
      tensColor: 1,
    });
  });
});

describe("the turn-off time", () => {
  it.each([
    [30, { value: 30, unit: "seconds" }],
    [60, { value: 1, unit: "minutes" }],
    [90, { value: 90, unit: "seconds" }],
    [3600, { value: 60, unit: "minutes" }],
    [0, { value: 0, unit: "seconds" }],
  ])("of %i s is shown as %o", (timeoutS, expected) => {
    expect(splitTimeout(timeoutS)).toEqual(expected);
  });

  it.each([
    ["5", "seconds", 5],
    ["4", "seconds", undefined],
    ["60", "minutes", 3600],
    ["61", "minutes", undefined],
    ["1.5", "minutes", 90],
    ["", "seconds", undefined],
  ] as const)("%j %s are %s s", (text, unit, expected) => {
    expect(parseTimeout(text, unit, limits)).toBe(expected);
  });

  it("tells its range", () => {
    expect(timeoutRangeText(limits)).toBe(
      "The time must be between 5 seconds and 60 minutes."
    );
  });
});

describe("the texts", () => {
  it("name a colour of the first palette, and give the value of another", () => {
    expect(["#000000", "#ff6000", "#12ab34"].map(colorName)).toEqual([
      "Black",
      "Orange",
      "#12AB34",
    ]);
  });

  it.each([
    [
      WriteSlotResponse.WRITE_ERR_INVALID_LAYERS,
      colorsOf(0),
      "The keyboard refused the colours.",
    ],
    [
      WriteSlotResponse.WRITE_ERR_INVALID_KEYS,
      colorsOf(0),
      "The keyboard refused the colours.",
    ],
    [
      WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS,
      { kind: "palette" },
      "The keyboard refused the colours.",
    ],
    [
      WriteSlotResponse.WRITE_ERR_INVALID_KEYS,
      { kind: "options" },
      "Pick ten different keys.",
    ],
    [
      WriteSlotResponse.WRITE_ERR_INVALID_TIMING,
      { kind: "options" },
      "The time must be between 5 seconds and 60 minutes.",
    ],
    [
      WriteSlotResponse.WRITE_ERR_GENERIC,
      { kind: "options" },
      "The keyboard could not change the LED settings. Try again.",
    ],
  ] as [WriteSlotResponse, LedPart, string][])(
    "tell why status %i was given for %o",
    (status, part, text) => {
      expect(writeLedErrorText(status, part, limits)).toBe(text);
    }
  );
});
