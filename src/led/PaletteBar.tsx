import { useState } from "react";
import type { NamedLayer } from "../keyboard/namedLayers";
import type { HexColor } from "../misc/color";
import { ColorChoice } from "./ColorChoice";
import { HEX_COLOR_TEXT, NO_COLOR, NO_COLOR_NAME } from "./model";
import { BUTTON_CLASS } from "./styles";
import type { usePaletteDraft } from "./usePaletteDraft";

export interface PaletteBarProps {
  palette: readonly HexColor[];
  // The colour to paint with, a palette index or NO_COLOR
  color: number;
  paletteDraft: ReturnType<typeof usePaletteDraft>;
  // The layers that can get the colours of the shown one
  otherLayers: NamedLayer[];
  onColorChange: (color: number) => void;
  onFill: () => void;
  onClear: () => void;
  onCopy: (layerId: number) => void;
}

// Choose and change the colour to paint with, and change a whole layer
export const PaletteBar = ({
  palette,
  color,
  paletteDraft: { draft, setDraft, isRefused, editorRef, onBlur },
  otherLayers,
  onColorChange,
  onFill,
  onClear,
  onCopy,
}: PaletteBarProps) => {
  const [chosenId, setChosenId] = useState<number | undefined>();
  const edit = (text: string) => setDraft({ index: color, text });
  const copyTarget =
    otherLayers.find(({ id }) => id === chosenId) ?? otherLayers[0];

  return (
    <div className="flex flex-col gap-2 p-2 bg-base-200">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 min-h-8">
        <ColorChoice
          label="Colour"
          palette={palette}
          value={color}
          noneLabel={NO_COLOR_NAME}
          onChange={(newColor) => {
            // Drop a value that was refused, since it belongs to the other colour
            setDraft(undefined);
            onColorChange(newColor);
          }}
        />
        {color !== NO_COLOR && (
          <div
            ref={editorRef}
            className="flex flex-wrap items-center gap-2"
            onBlur={onBlur}
          >
            <label className="flex items-center gap-1">
              Change this colour
              <input
                type="color"
                value={palette[color]}
                // Take the focus, so that whatever comes next ends the edit
                onClick={(e) => e.currentTarget.focus()}
                onChange={(e) => {
                  e.currentTarget.focus();
                  edit(e.currentTarget.value);
                }}
              />
            </label>
            <input
              type="text"
              aria-label="Colour value"
              className="w-24 h-8 px-1 rounded"
              spellCheck={false}
              value={
                draft?.index === color
                  ? draft.text
                  : palette[color].toUpperCase()
              }
              onChange={(e) => edit(e.target.value)}
            />
            {isRefused && <p role="alert">{HEX_COLOR_TEXT}</p>}
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <button type="button" className={BUTTON_CLASS} onClick={onFill}>
          Fill layer
        </button>
        <button type="button" className={BUTTON_CLASS} onClick={onClear}>
          Clear layer
        </button>
        {copyTarget && (
          <>
            <label className="ml-4">
              Copy the colours to{" "}
              <select
                className="h-8 rounded"
                value={copyTarget.id}
                onChange={(e) => setChosenId(parseInt(e.target.value))}
              >
                {otherLayers.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className={BUTTON_CLASS}
              onClick={() => onCopy(copyTarget.id)}
            >
              Copy
            </button>
          </>
        )}
      </div>
      <p className="opacity-70">
        Paint the keys of a layer with a colour of the palette. A key without a
        colour shows the layer below when the key is transparent on this layer,
        and is dark otherwise. A changed palette colour changes every key that
        uses it.
      </p>
      <p className="opacity-70">
        While this section is open, the keyboard shows this layer, also when the
        LEDs are switched off.
      </p>
    </div>
  );
};
