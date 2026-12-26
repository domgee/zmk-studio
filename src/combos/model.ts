import type { BehaviorBinding } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import {
  FeatureId,
  WriteSlotResponse,
  type Combo as ComboMessage,
  type Limits,
  type Request,
  type Slot,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import type { BehaviorMap } from "../device/useDeviceData";
import type { DualFunction, KeyOutput } from "../dualFunction/model";
import { clamp } from "../misc/clamp";

export type Combo = ComboMessage & {
  binding: BehaviorBinding;
  // A tap and hold that the keyboard does not have yet. It replaces the binding once it is written
  output?: DualFunction;
};

// One entry per slot of the keyboard. A free slot is undefined
export type ComboSlots = readonly (Combo | undefined)[];

// Give a combo with some of its fields changed
export type ComboUpdate = (combo: Combo) => Combo;

export const COMBO_MIN_KEYS = 2;

const NEW_COMBO_WINDOW_MS = 50;
const NEW_COMBO_IDLE_MS = 100;
const NEW_COMBO_OUTPUT = "Key Press";

export function toComboSlots(slots: Slot[], slotCount: number): ComboSlots {
  const combos = Array.from<Combo | undefined>({ length: slotCount });

  for (const { slot, combo } of slots) {
    if (combo && slot < slotCount) {
      combos[slot] = {
        ...combo,
        keyPositions: [...combo.keyPositions].sort((a, b) => a - b),
        binding: combo.binding ?? { behaviorId: 0, param1: 0, param2: 0 },
      };
    }
  }

  return combos;
}

// Get the request that puts a combo in a slot, or frees the slot without one
export const toRequest = (slot: number, combo: Combo | undefined): Request =>
  combo
    ? { writeSlot: { feature: FeatureId.FEATURE_COMBOS, slot, combo } }
    : { clearSlot: { feature: FeatureId.FEATURE_COMBOS, slot } };

export const outputOf = ({ binding, output }: Combo): KeyOutput =>
  output ?? binding;

export function lowestFreeSlot(combos: ComboSlots): number | undefined {
  const slot = combos.findIndex((c) => !c);
  return slot === -1 ? undefined : slot;
}

// The mask has one bit per layer id, so it follows a layer that moves
export const layerBit = (layerId: number) => (1 << layerId) >>> 0;

export const hasLayer = (mask: number, layerId: number) =>
  (mask & layerBit(layerId)) !== 0;

export const setLayer = (mask: number, layerId: number, on: boolean) =>
  (on ? mask | layerBit(layerId) : mask & ~layerBit(layerId)) >>> 0;

export const layersToMask = (layerIds: number[]) =>
  layerIds.reduce((mask, id) => (mask | layerBit(id)) >>> 0, 0);

// Get the layers a mask still holds although they are not in the keymap
export const removedLayerIds = (mask: number, layerIds: number[]) =>
  Array.from({ length: 32 }, (_, id) => id).filter(
    (id) => hasLayer(mask, id) && !layerIds.includes(id)
  );

export const defaultIdleMs = (limits: Limits) =>
  clamp(NEW_COMBO_IDLE_MS, 0, limits.comboIdleMaxMs);

export function newCombo(
  layerId: number,
  behaviors: BehaviorMap,
  limits: Limits
): Combo {
  const all = Object.values(behaviors);
  const output =
    all.find((b) => b.displayName === NEW_COMBO_OUTPUT) ?? all[0];

  return {
    keyPositions: [],
    binding: { behaviorId: output?.id ?? 0, param1: 0, param2: 0 },
    layerMask: layerBit(layerId),
    windowMs: clamp(
      NEW_COMBO_WINDOW_MS,
      limits.comboWindowMinMs,
      limits.comboWindowMaxMs
    ),
    idleMs: defaultIdleMs(limits),
    releaseOnLastKey: false,
    enabled: true,
  };
}

export function writeErrorText(status: WriteSlotResponse | undefined): string {
  switch (status) {
    case WriteSlotResponse.WRITE_ERR_INVALID_SLOT:
      return "The keyboard has no room for this combo.";
    case WriteSlotResponse.WRITE_ERR_INVALID_KEYS:
      return "The keyboard refused the keys of the combo.";
    case WriteSlotResponse.WRITE_ERR_INVALID_BEHAVIOR:
      return "The keyboard does not have the output of the combo.";
    case WriteSlotResponse.WRITE_ERR_INVALID_PARAMETERS:
      return "The keyboard refused the output of the combo.";
    case WriteSlotResponse.WRITE_ERR_INVALID_LAYERS:
      return "The keyboard refused the layers of the combo.";
    case WriteSlotResponse.WRITE_ERR_INVALID_TIMING:
      return "The keyboard refused the times of the combo.";
    default:
      return "The keyboard could not change the combo. Try again.";
  }
}

export const SLOT_TAKEN_TEXT =
  "The place of the new combo was taken meanwhile. Change it once more to add it.";

export const NO_FREE_SLOT_TEXT = "The keyboard has no room for another combo.";

export const COMBO_GONE_TEXT = "The combo is not on the keyboard anymore.";

export const CLEAR_ERROR_TEXT =
  "The keyboard could not delete the combo. Try again.";
