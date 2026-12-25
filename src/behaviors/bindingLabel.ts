import type { BehaviorParameterValueDescription } from "@zmkfirmware/zmk-studio-ts-client/behaviors";
import type { BehaviorBinding } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { BehaviorMap } from "../device/useDeviceData";
import {
  hid_usage_get_label,
  hid_usage_page_and_id_from_usage,
} from "../hid-usages";
import { removedLayerName, type NamedLayer } from "../keyboard/namedLayers";
import { all_mods, mod_labels } from "./HidUsagePicker";
import { findParameterSet, validateValue } from "./parameters";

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

// Describe a binding in one line, with its key or layer by name
export function bindingLabel(
  { behaviorId, param1, param2 }: BehaviorBinding,
  behaviors: BehaviorMap,
  layers: NamedLayer[]
): string {
  const behavior = behaviors[behaviorId];
  if (!behavior) {
    return "Unknown output";
  }

  const layerIds = layers.map(({ id }) => id);
  const set = findParameterSet(behavior.metadata, layerIds, param1);

  return [
    behavior.displayName,
    valueLabel(param1, set?.param1 ?? [], layers),
    valueLabel(param2, set?.param2 ?? [], layers),
  ]
    .filter(Boolean)
    .join(" ");
}
