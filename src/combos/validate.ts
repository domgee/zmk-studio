import { validateBinding } from "../behaviors/parameters";
import type { BehaviorMap } from "../device/useDeviceData";
import type { NamedLayer } from "../keyboard/namedLayers";
import { COMBO_MIN_KEYS, hasLayer, type Combo, type ComboSlots } from "./model";

export const hasEnoughKeys = ({ keyPositions }: Pick<Combo, "keyPositions">) =>
  keyPositions.length >= COMBO_MIN_KEYS;

export function hasValidOutput(
  { binding }: Pick<Combo, "binding">,
  behaviors: BehaviorMap,
  layerIds: number[]
): boolean {
  const behavior = behaviors[binding.behaviorId];
  return (
    !!behavior &&
    validateBinding(
      behavior.metadata,
      layerIds,
      binding.param1,
      binding.param2
    )
  );
}

const haveSameKeys = (a: Combo, b: Combo) =>
  a.keyPositions.length === b.keyPositions.length &&
  a.keyPositions.every((k) => b.keyPositions.includes(k));

export interface ComboCheck {
  // Not set for a draft
  slot?: number;
  combo: Combo;
  // The keyboard does not have the combo yet
  isDraft: boolean;
  combos: ComboSlots;
  layers: NamedLayer[];
  behaviors: BehaviorMap;
}

// Get what keeps a combo from working as the user may expect
export function comboWarnings({
  slot,
  combo,
  isDraft,
  combos,
  layers,
  behaviors,
}: ComboCheck): string[] {
  const warnings: string[] = [];

  if (!hasEnoughKeys(combo)) {
    const needed = `A combo needs at least ${COMBO_MIN_KEYS} keys.`;
    warnings.push(
      isDraft
        ? needed
        : `${needed} The keyboard still uses the last valid keys.`
    );
  }

  const { behaviorId } = combo.binding;
  if (!behaviors[behaviorId]) {
    const id = behaviorId.toString(16).toUpperCase().padStart(4, "0");
    warnings.push(
      `This firmware does not have this combo's output (behavior 0x${id}). The combo is off until you choose another output.`
    );
  }

  const ownLayers = layers.filter(({ id }) => hasLayer(combo.layerMask, id));
  if (ownLayers.length === 0) {
    warnings.push("This combo is on no layer, so it never fires.");
  }

  if (combo.enabled && hasEnoughKeys(combo)) {
    combos.forEach((other, otherSlot) => {
      if (!other?.enabled || otherSlot === slot || !haveSameKeys(combo, other)) {
        return;
      }

      const shared = ownLayers.find(({ id }) => hasLayer(other.layerMask, id));
      if (shared) {
        warnings.push(
          `Combo ${otherSlot + 1} has the same keys on layer ${shared.name}. The combo with the lower number wins.`
        );
      }
    });
  }

  return warnings;
}
