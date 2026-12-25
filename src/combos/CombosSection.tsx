import { useMemo } from "react";
import type {
  Keymap,
  PhysicalLayout,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { Limits } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { useDevice } from "../device/DeviceContext";
import type { BehaviorMap } from "../device/useDeviceData";
import { KeyPositionPicker } from "../keyboard/KeyPositionPicker";
import { renderLayerKey } from "../keyboard/layoutKeyPositions";
import { namedLayers } from "../keyboard/namedLayers";
import { ComboEditor } from "./ComboEditor";
import { ComboList } from "./ComboList";
import { newCombo, type ComboSlots } from "./model";
import { useComboEditor } from "./useComboEditor";
import { comboWarnings } from "./validate";

export const CombosSection = () => {
  const {
    settingsInfo,
    behaviors,
    layouts,
    selectedPhysicalLayoutIndex,
    keymap,
    combos,
    selectedLayerIndex,
  } = useDevice();

  const limits = settingsInfo?.limits;
  const layout = layouts?.[selectedPhysicalLayoutIndex];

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
      behaviors={behaviors}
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
  behaviors: BehaviorMap;
  layerIndex: number;
}

const Combos = ({
  combos,
  limits,
  layout,
  keymap,
  behaviors,
  layerIndex,
}: CombosProps) => {
  const layers = useMemo(() => namedLayers(keymap), [keymap]);
  const layerInView = keymap.layers[layerIndex];
  const { selected, refusals, select, startDraft, change, remove } =
    useComboEditor(
      combos,
      layers.map(({ id }) => id)
    );

  const renderKey = useMemo(
    () => renderLayerKey(layerInView, behaviors),
    [layerInView, behaviors]
  );

  return (
    <div className="grid grid-cols-[14rem_minmax(0,1fr)] grid-rows-[minmax(0,1fr)] bg-base-300 min-w-0 min-h-0">
      <div className="p-2 bg-base-200 min-h-0">
        <ComboList
          combos={combos}
          draft={selected?.isDraft ? selected : undefined}
          selectedSlot={selected?.slot}
          layers={layers}
          behaviors={behaviors}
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
              onChange={(keyPositions) => change({ keyPositions })}
            />
          </div>
          <div className="p-2 bg-base-200 max-h-[50vh] overflow-auto">
            <ComboEditor
              key={`${selected.slot}-${refusals}`}
              {...selected}
              warnings={comboWarnings({ ...selected, combos, layers, behaviors })}
              layers={layers}
              behaviors={behaviors}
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
