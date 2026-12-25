import { useEffect, useState } from "react";
import type { Limits } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { BehaviorBindingPicker } from "../behaviors/BehaviorBindingPicker";
import type { BehaviorMap } from "../device/useDeviceData";
import { removedLayerName, type NamedLayer } from "../keyboard/namedLayers";
import {
  clamp,
  defaultIdleMs,
  hasLayer,
  layersToMask,
  removedLayerIds,
  setLayer,
  type Combo,
  type ComboUpdate,
} from "./model";

const FIELD_CLASS = "flex flex-col gap-1";
const BUTTON_CLASS =
  "rounded bg-base-100 hover:bg-base-300 disabled:opacity-50 px-3 py-1";

interface MsFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}

// Take the number when the user leaves the field or presses Enter, so half a number is never used
const MsField = ({ label, value, min, max, onChange }: MsFieldProps) => {
  const [text, setText] = useState(value.toString());

  useEffect(() => setText(value.toString()), [value]);

  const commit = () => {
    const entered = Math.round(parseFloat(text));
    const accepted = Number.isNaN(entered) ? value : clamp(entered, min, max);

    setText(accepted.toString());
    if (accepted !== value) {
      onChange(accepted);
    }
  };

  return (
    <label>
      {label}{" "}
      <input
        type="number"
        className="w-20 h-8 px-1 rounded"
        min={min}
        max={max}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
      />{" "}
      ms
    </label>
  );
};

export interface ComboEditorProps {
  // Not set for a draft
  slot?: number;
  combo: Combo;
  isDraft: boolean;
  warnings: string[];
  layers: NamedLayer[];
  behaviors: BehaviorMap;
  limits: Limits;
  onChange: (update: ComboUpdate) => void;
  onDelete: () => void;
}

export const ComboEditor = ({
  slot,
  combo,
  isDraft,
  warnings,
  layers,
  behaviors,
  limits,
  onChange,
  onDelete,
}: ComboEditorProps) => {
  const { layerMask, windowMs, idleMs, releaseOnLastKey, enabled } = combo;
  const layerIds = layers.map(({ id }) => id);
  const removedIds = removedLayerIds(layerMask, layerIds);
  const layerChoices = [
    ...layers,
    ...removedIds.map((id) => ({ id, name: removedLayerName(id) })),
  ];

  const title = isDraft || slot === undefined ? "New combo" : `Combo ${slot + 1}`;
  const set = (fields: Partial<Combo>) =>
    onChange((current) => ({ ...current, ...fields }));
  const setLayers = (change: (mask: number) => number) =>
    onChange((current) => ({
      ...current,
      layerMask: change(current.layerMask),
    }));

  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <div className="flex items-center gap-4">
        <h2>{title}</h2>
        <label className="flex items-center gap-1">
          <input
            type="checkbox"
            role="switch"
            checked={enabled}
            onChange={(e) => set({ enabled: e.target.checked })}
          />
          On
        </label>
        <button
          type="button"
          className={`${BUTTON_CLASS} ml-auto`}
          onClick={onDelete}
        >
          Delete combo
        </button>
      </div>

      {isDraft && (
        <p>
          The keyboard gets this combo when it has enough keys and an output.
        </p>
      )}
      {warnings.map((text) => (
        <p key={text} role="note" className="border-l-4 border-accent pl-2">
          {text}
        </p>
      ))}

      <fieldset className={FIELD_CLASS}>
        <legend>Output</legend>
        <BehaviorBindingPicker
          binding={combo.binding}
          behaviors={Object.values(behaviors)}
          layers={layers}
          onBindingChanged={(binding) => set({ binding })}
          onIncompleteBinding={
            isDraft ? (binding) => set({ binding }) : undefined
          }
        />
      </fieldset>

      <fieldset className={FIELD_CLASS}>
        <legend>Layers</legend>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
          {layerChoices.map(({ id, name }) => (
            <label key={id} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={hasLayer(layerMask, id)}
                onChange={(e) => {
                  const on = e.target.checked;
                  setLayers((mask) => setLayer(mask, id, on));
                }}
              />
              {name}
            </label>
          ))}
          <button
            type="button"
            className={BUTTON_CLASS}
            onClick={() =>
              setLayers((mask) => (mask | layersToMask(layerIds)) >>> 0)
            }
          >
            All
          </button>
          <button
            type="button"
            className={BUTTON_CLASS}
            onClick={() => setLayers(() => 0)}
          >
            None
          </button>
        </div>
      </fieldset>

      <fieldset className={FIELD_CLASS}>
        <legend>Timing</legend>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-1">
          <MsField
            label="Press all keys within"
            value={windowMs}
            min={limits.comboWindowMinMs}
            max={limits.comboWindowMaxMs}
            onChange={(value) => set({ windowMs: value })}
          />
          <label className="flex items-center gap-1">
            <input
              type="checkbox"
              checked={idleMs > 0}
              onChange={(e) =>
                set({ idleMs: e.target.checked ? defaultIdleMs(limits) : 0 })
              }
            />
            Only after a pause in typing
          </label>
          {idleMs > 0 && (
            <MsField
              label="Pause"
              value={idleMs}
              min={1}
              max={limits.comboIdleMaxMs}
              onChange={(value) => set({ idleMs: value })}
            />
          )}
        </div>
      </fieldset>

      <fieldset className={FIELD_CLASS}>
        <legend>Release the output</legend>
        <div className="flex flex-wrap gap-x-6 gap-y-1">
          {[
            { label: "When the first key is released", onLastKey: false },
            { label: "When the last key is released", onLastKey: true },
          ].map(({ label, onLastKey }) => (
            <label key={label} className="flex items-center gap-1">
              <input
                type="radio"
                name="combo-release"
                checked={releaseOnLastKey === onLastKey}
                onChange={() => set({ releaseOnLastKey: onLastKey })}
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
    </section>
  );
};
