import { useMemo } from "react";
import type {
  Keymap,
  PhysicalLayout,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { Limits } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { bindingLabel } from "../behaviors/bindingLabel";
import { useDevice } from "../device/DeviceContext";
import type { BehaviorMap } from "../device/useDeviceData";
import type { DualFunctionKeys } from "../dualFunction/model";
import { KeyPositionPicker } from "../keyboard/KeyPositionPicker";
import { renderLayerKey } from "../keyboard/layoutKeyPositions";
import { namedLayers, type NamedLayer } from "../keyboard/namedLayers";
import { ComboEditor } from "./ComboEditor";
import { ComboList } from "./ComboList";
import { newCombo, type ComboSlots } from "./model";
import { useComboEditor } from "./useComboEditor";
import { comboWarnings } from "./validate";

export const CombosSection = () => {
  const {
    settingsInfo,
    behaviors,
    dualFunctions,
    layouts,
    selectedPhysicalLayoutIndex,
    keymap,
    combos,
    combosFailed,
    refreshCombos,
    selectedLayerIndex,
  } = useDevice();

  const limits = settingsInfo?.limits;
  const layout = layouts?.[selectedPhysicalLayoutIndex];
  const layers = useMemo(() => (keymap ? namedLayers(keymap) : []), [keymap]);

  // Keep it here, since the view below goes away while the combos are read again
  const editor = useComboEditor(
    combos,
    layers.map(({ id }) => id)
  );

  if (combosFailed) {
    return (
      <div className="flex flex-col items-start gap-2 p-4 bg-base-300">
        <p>The combos could not be read from the keyboard.</p>
        <button
          type="button"
          className="rounded bg-base-100 hover:bg-base-200 px-3 py-1"
          onClick={refreshCombos}
        >
          Read again
        </button>
      </div>
    );
  }

  // Wait for the behaviors too, since every output looks unknown without them
  if (
    !limits ||
    !layout ||
    !keymap ||
    !combos ||
    Object.keys(behaviors).length === 0
  ) {
    return (
      <p className="p-4 bg-base-300">
        The combos are not read from the keyboard yet.
      </p>
    );
  }

  return (
    <Combos
      combos={combos}
      limits={limits}
      layout={layout}
      keymap={keymap}
      layers={layers}
      behaviors={behaviors}
      dualFunctions={dualFunctions}
      editor={editor}
      // The index is one too high until the removal of the last layer is rendered
      layerIndex={Math.min(selectedLayerIndex, keymap.layers.length - 1)}
    />
  );
};

interface CombosProps {
  combos: ComboSlots;
  limits: Limits;
  layout: PhysicalLayout;
  keymap: Keymap;
  layers: NamedLayer[];
  behaviors: BehaviorMap;
  dualFunctions: DualFunctionKeys | undefined;
  editor: ReturnType<typeof useComboEditor>;
  layerIndex: number;
}

const Combos = ({
  combos,
  limits,
  layout,
  keymap,
  layers,
  behaviors,
  dualFunctions,
  editor,
  layerIndex,
}: CombosProps) => {
  const layerInView = keymap.layers[layerIndex];
  const {
    selected,
    refusals,
    select,
    startDraft,
    change,
    changeKeys,
    remove,
  } = editor;

  const renderKey = useMemo(() => {
    const render = renderLayerKey(
      layerInView,
      behaviors,
      layers,
      dualFunctions
    );

    return (index: number) => {
      const binding = layerInView.bindings[index];
      const name = `Key ${index + 1}`;
      return {
        label: binding
          ? `${name}, ${bindingLabel(binding, behaviors, layers, dualFunctions)}`
          : name,
        // A dual-function key has a label of its own
        ...render(index),
      };
    };
  }, [layerInView, behaviors, layers, dualFunctions]);

  return (
    <div className="grid grid-cols-[14rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] bg-base-300 min-w-0 min-h-0">
      <div className="p-2 bg-base-200 min-h-0">
        <ComboList
          combos={combos}
          draft={selected?.isDraft ? selected.combo : undefined}
          selectedSlot={selected?.slot}
          layers={layers}
          behaviors={behaviors}
          dualFunctions={dualFunctions}
          layoutKeys={layout.keys}
          onSelected={select}
          onAdd={() => startDraft(newCombo(layerInView.id, behaviors, limits))}
        />
      </div>
      {selected ? (
        <div className="grid grid-rows-[minmax(8rem,1fr)_auto] min-w-0 min-h-0">
          <div className="p-2 min-w-0 min-h-0">
            <KeyPositionPicker
              layoutKeys={layout.keys}
              renderKey={renderKey}
              value={selected.combo.keyPositions}
              max={limits.comboMaxKeys}
              note={`Keys of layer ${layers[layerIndex].name}`}
              onChange={changeKeys}
            />
          </div>
          <div className="p-2 bg-base-200 max-h-[50vh] overflow-auto">
            <ComboEditor
              key={`${selected.id}-${refusals}`}
              slot={selected.slot}
              combo={selected.combo}
              isDraft={selected.isDraft}
              warnings={comboWarnings({ ...selected, combos, layers, behaviors })}
              layers={layers}
              behaviors={behaviors}
              dualFunctions={dualFunctions}
              limits={limits}
              onChange={change}
              onDelete={remove}
            />
          </div>
        </div>
      ) : (
        <p className="p-4">Select a combo or add one.</p>
      )}
    </div>
  );
};
