import type { BehaviorParameterValueDescription } from "@zmkfirmware/zmk-studio-ts-client/behaviors";
import type { BehaviorBinding } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { BehaviorMap } from "../device/useDeviceData";
import {
  type DualFunctionKeys,
  isDualFunction,
  type KeyOutput,
  readDualFunction,
  slotOf,
} from "../dualFunction/model";
import {
  hid_usage_get_label,
  hid_usage_page_and_id_from_usage,
} from "../hid-usages";
import { removedLayerName, type NamedLayer } from "../keyboard/namedLayers";
import { all_mods, mod_labels } from "./HidUsagePicker";
import { KEY_PRESS_ID, MOMENTARY_LAYER_ID } from "./behaviorIds";
import { findParameterSet, validateValue } from "./parameters";

export const DUAL_FUNCTION_NAME = "Dual-function";

function usageLabel(usage: number): string {
  const [page, id] = hid_usage_page_and_id_from_usage(usage);
  const mods = all_mods.filter((m) => (usage >>> 24) & m);
  const key = hid_usage_get_label(page & 0xff, id) ?? "Unknown key";

  return [
    ...mods.map((m) => mod_labels[m]),
    key.replace(/^Keyboard /, ""),
  ].join(" + ");
}

function valueLabel(
  value: number,
  descriptions: BehaviorParameterValueDescription[],
  layers: NamedLayer[]
): string | undefined {
  const layerIds = layers.map(({ id }) => id);
  const match =
    descriptions.find((d) => validateValue(layerIds, value, [d])) ??
    descriptions.find((d) => d.layerId);

  if (match?.constant !== undefined) {
    return match.name;
  }

  if (match?.range) {
    return value.toString();
  }

  if (match?.hidUsage) {
    return usageLabel(value);
  }

  if (match?.layerId) {
    return (
      layers.find(({ id }) => id === value)?.name ?? removedLayerName(value)
    );
  }

  return undefined;
}

// Get the name of a first parameter that is one of a fixed set, or undefined for any other
export const choiceLabel = (
  { behaviorId, param1 }: BehaviorBinding,
  behaviors: BehaviorMap
): string | undefined =>
  behaviors[behaviorId]?.metadata
    .flatMap((set) => set.param1)
    .find(({ constant }) => constant === param1)?.name;

// Describe a behavior with its key or layer by name
function singleLabel(
  { behaviorId, param1, param2 }: BehaviorBinding,
  behaviors: BehaviorMap,
  layers: NamedLayer[],
  hideName = false
): string {
  const behavior = behaviors[behaviorId];
  if (!behavior) {
    return "Unknown output";
  }

  const layerIds = layers.map(({ id }) => id);
  const set = findParameterSet(behavior.metadata, layerIds, param1);

  const values = [
    valueLabel(param1, set?.param1 ?? [], layers),
    valueLabel(param2, set?.param2 ?? [], layers),
  ].filter(Boolean);

  return (
    hideName && values.length > 0 ? values : [behavior.displayName, ...values]
  ).join(" ");
}

// Describe a tap or a hold. A key and a layer need no more than their name
export function actionLabel(
  action: BehaviorBinding,
  behaviors: BehaviorMap,
  layers: NamedLayer[]
): string {
  const isKeyOrLayer = [KEY_PRESS_ID, MOMENTARY_LAYER_ID].includes(
    action.behaviorId
  );

  return singleLabel(action, behaviors, layers, isKeyOrLayer);
}

// Describe what a key or a combo does in one line, without the slot number of a tap and hold that are not known
export function bindingLabel(
  output: KeyOutput,
  behaviors: BehaviorMap,
  layers: NamedLayer[],
  dualFunctions?: DualFunctionKeys
): string {
  const actions = readDualFunction(output, dualFunctions);
  if (actions?.tap && actions.hold) {
    const { tap, hold } = actions;
    return `Tap ${actionLabel(tap, behaviors, layers)}, hold ${actionLabel(hold, behaviors, layers)}`;
  }

  return isDualFunction(output) || slotOf(output) !== undefined
    ? DUAL_FUNCTION_NAME
    : singleLabel(output, behaviors, layers);
}
