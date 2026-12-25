import { Plus } from "lucide-react";
import type { KeyPhysicalAttrs } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import { bindingLabel } from "../behaviors/bindingLabel";
import type { BehaviorMap } from "../device/useDeviceData";
import type { NamedLayer } from "../keyboard/namedLayers";
import { KeysPicture } from "./KeysPicture";
import {
  hasLayer,
  lowestFreeSlot,
  removedLayerIds,
  type Combo,
  type ComboSlots,
} from "./model";

function layersLabel(mask: number, layers: NamedLayer[]): string {
  const names = layers
    .filter(({ id }) => hasLayer(mask, id))
    .map(({ name }) => name);
  const removed = removedLayerIds(
    mask,
    layers.map(({ id }) => id)
  );

  return [...names, ...removed.map(() => "Removed layer")].join(", ");
}

export interface ComboListProps {
  combos: ComboSlots;
  // The new combo that is being filled in and is not on the keyboard yet
  draft?: { slot: number; combo: Combo };
  selectedSlot: number | undefined;
  layers: NamedLayer[];
  behaviors: BehaviorMap;
  layoutKeys: KeyPhysicalAttrs[];
  onSelected: (slot: number) => void;
  onAdd: () => void;
}

export const ComboList = ({
  combos,
  draft,
  selectedSlot,
  layers,
  behaviors,
  layoutKeys,
  onSelected,
  onAdd,
}: ComboListProps) => {
  const rows = combos.flatMap((stored, slot) => {
    const isDraft = draft?.slot === slot;
    const combo = isDraft ? draft.combo : stored;
    return combo ? [{ slot, combo, isDraft }] : [];
  });
  const used = combos.filter(Boolean).length;

  return (
    <div className="flex flex-col gap-2 min-h-0 h-full">
      <h2>
        Combos, {used} of {combos.length}
      </h2>
      <button
        type="button"
        className="flex items-center justify-center gap-1 rounded bg-base-100 hover:bg-base-300 disabled:opacity-50 px-3 py-1"
        disabled={lowestFreeSlot(combos) === undefined}
        onClick={onAdd}
      >
        <Plus className="size-4" />
        Add combo
      </button>
      <ul
        aria-label="Combos"
        className="flex flex-col gap-1 min-h-0 overflow-y-auto"
      >
        {rows.map(({ slot, combo, isDraft }) => (
          <li key={slot}>
            <button
              type="button"
              aria-current={slot === selectedSlot}
              className="w-full flex flex-col gap-1 p-2 text-left rounded hover:bg-base-300 aria-[current=true]:bg-primary aria-[current=true]:text-primary-content"
              onClick={() => onSelected(slot)}
            >
              <span className="flex justify-between gap-2">
                <span>
                  {slot + 1}.{" "}
                  {isDraft
                    ? "New combo"
                    : bindingLabel(combo.binding, behaviors, layers)}
                </span>
                {!combo.enabled && <span>Off</span>}
              </span>
              <KeysPicture
                layoutKeys={layoutKeys}
                selected={combo.keyPositions}
              />
              <span className="opacity-70">
                {layersLabel(combo.layerMask, layers) || "No layer"}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
};
