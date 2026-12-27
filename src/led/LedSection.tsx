import { useMemo, useState } from "react";
import type {
  Keymap,
  PhysicalLayout,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type {
  LedOptions,
  Limits,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { useDevice } from "../device/DeviceContext";
import { parseHexColor } from "../misc/color";
import { renderNamedLayerKey } from "../keyboard/layoutKeyPositions";
import { namedLayers } from "../keyboard/namedLayers";
import { BatteryKeyPanel } from "./BatteryKeyPanel";
import { DigitKeysPicker } from "./DigitKeysPicker";
import { LedLayerList } from "./LedLayerList";
import { LedLayout } from "./LedLayout";
import { LedOptionsPanel } from "./LedOptionsPanel";
import {
  changeLedOptions,
  changePaletteColor,
  clearLayer,
  copyLayer,
  fillLayer,
  LED_NOT_READ_YET_TEXT,
  LED_UNREAD_TEXT,
  type LedSettings,
  paintKeys,
} from "./model";
import { PaletteBar } from "./PaletteBar";
import { useShownLayer } from "./useLedPreview";
import { usePaletteDraft } from "./usePaletteDraft";

// Start with a colour that can be seen, since the palette of the keyboard begins with black
const START_COLOR = 1;

export const LedSection = () => {
  const {
    settingsInfo,
    behaviors,
    layouts,
    selectedPhysicalLayoutIndex,
    keymap,
    ledSettings,
    ledSettingsFailed,
    refreshLedSettings,
    ledPreview,
    selectedLayerIndex,
  } = useDevice();
  // Keep it here, since the view below goes away while the settings are read again
  const [color, setColor] = useState(START_COLOR);

  // The index is one too high until the removal of the last layer is rendered
  const layerIndex = Math.min(
    selectedLayerIndex,
    (keymap?.layers.length ?? 1) - 1
  );
  useShownLayer(ledPreview, keymap?.layers[layerIndex]?.id);

  // Take a layer without colours as not read, since an empty one would hide what the keyboard has
  const hasMissingLayer =
    !!ledSettings &&
    !!keymap?.layers.some(({ id }) => !ledSettings.colors.has(id));

  if (ledSettingsFailed || hasMissingLayer) {
    return (
      <div className="flex flex-col items-start gap-2 p-4 bg-base-300">
        <p>{LED_UNREAD_TEXT}</p>
        <button
          type="button"
          className="rounded bg-base-100 hover:bg-base-200 px-3 py-1"
          onClick={refreshLedSettings}
        >
          Read again
        </button>
      </div>
    );
  }

  const limits = settingsInfo?.limits;
  const layout = layouts?.[selectedPhysicalLayoutIndex];

  // Wait for the behaviors too, since every key looks unknown without them
  if (
    !limits ||
    !layout ||
    !keymap ||
    !ledSettings ||
    Object.keys(behaviors).length === 0
  ) {
    return <p className="p-4 bg-base-300">{LED_NOT_READ_YET_TEXT}</p>;
  }

  return (
    <Leds
      settings={ledSettings}
      limits={limits}
      layout={layout}
      keymap={keymap}
      layerIndex={layerIndex}
      color={color}
      onColorChange={setColor}
    />
  );
};

interface LedsProps {
  settings: LedSettings;
  limits: Limits;
  layout: PhysicalLayout;
  keymap: Keymap;
  layerIndex: number;
  color: number;
  onColorChange: (color: number) => void;
}

const Leds = ({
  settings,
  limits,
  layout,
  keymap,
  layerIndex,
  color,
  onColorChange,
}: LedsProps) => {
  const {
    behaviors,
    dualFunctions,
    changeLed,
    canChangeLed,
    setSelectedLayerIndex,
  } = useDevice();
  const [isPicking, setIsPicking] = useState(false);
  const paletteDraft = usePaletteDraft((index, newColor) => {
    // A lock or a lost connection ends the edit too, and then there is nothing to change
    if (canChangeLed()) {
      changeLed(changePaletteColor(index, newColor));
    }
  });

  const layer = keymap.layers[layerIndex];
  const layers = useMemo(() => namedLayers(keymap), [keymap]);
  const renderKey = useMemo(
    () => renderNamedLayerKey(layer, behaviors, layers, dualFunctions),
    [layer, behaviors, layers, dualFunctions]
  );

  // Show the colour that is being edited wherever it is used
  const { draft } = paletteDraft;
  const palette = useMemo(
    () =>
      settings.palette.map((stored, index) =>
        index === draft?.index ? parseHexColor(draft.text) ?? stored : stored
      ),
    [draft, settings.palette]
  );

  const changeOptions = (changes: Partial<LedOptions>) =>
    changeLed(changeLedOptions(changes));

  return (
    <div className="grid grid-cols-[14rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] bg-base-300 min-w-0 min-h-0">
      <div className="p-2 bg-base-200 min-h-0">
        <LedLayerList
          layers={layers}
          selectedIndex={layerIndex}
          onSelected={setSelectedLayerIndex}
        />
      </div>
      <div className="grid grid-rows-[auto_minmax(8rem,1fr)_auto] min-w-0 min-h-0">
        <PaletteBar
          palette={palette}
          color={color}
          paletteDraft={paletteDraft}
          otherLayers={layers.filter(({ id }) => id !== layer.id)}
          onColorChange={onColorChange}
          onFill={() => changeLed(fillLayer(layer.id, color))}
          onClear={() => changeLed(clearLayer(layer.id))}
          onCopy={(toId) => changeLed(copyLayer(layer.id, toId))}
        />
        <div className="p-2 min-w-0 min-h-0">
          {isPicking ? (
            <DigitKeysPicker
              layoutKeys={layout.keys}
              renderKey={renderKey}
              onPicked={(digitPositions) => {
                setIsPicking(false);
                changeOptions({ digitPositions });
              }}
              onCancel={() => setIsPicking(false)}
            />
          ) : (
            <LedLayout
              // Drop an unfinished stroke when another layer is shown
              key={layer.id}
              layoutKeys={layout.keys}
              renderKey={renderKey}
              colors={settings.colors.get(layer.id)!}
              palette={palette}
              color={color}
              onPaint={(positions, paintColor) =>
                changeLed(paintKeys(layer.id, positions, paintColor))
              }
            />
          )}
        </div>
        <div className="flex flex-col gap-3 p-2 bg-base-200 max-h-[35vh] overflow-auto">
          <LedOptionsPanel
            options={settings.options}
            limits={limits}
            onChange={changeOptions}
          />
          <BatteryKeyPanel
            options={settings.options}
            palette={palette}
            layoutKeys={layout.keys}
            isPicking={isPicking}
            onPickDigits={() => setIsPicking(true)}
            onChange={changeOptions}
          />
        </div>
      </div>
    </div>
  );
};
