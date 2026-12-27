import type { ReactNode } from "react";
import type {
  KeyPhysicalAttrs,
  Layer,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import { KEY_PRESS_ID } from "../behaviors/behaviorIds";
import {
  actionLabel,
  bindingLabel,
  choiceLabel,
  DUAL_FUNCTION_NAME,
} from "../behaviors/bindingLabel";
import type { BehaviorMap } from "../device/useDeviceData";
import {
  type DualFunctionKeys,
  readDualFunction,
  slotOf,
} from "../dualFunction/model";
import type { HexColor } from "../misc/color";
import { hasModifiers } from "../hid-usages";
import { HidUsageLabel } from "./HidUsageLabel";
import type { NamedLayer } from "./namedLayers";
import type { KeyPosition } from "./PhysicalLayout";

// Give what to show on a key. The index is the key position
export type RenderLayoutKey = (index: number) => {
  id: string;
  header?: string;
  corner?: string;
  label?: string;
  // The colour of the key, or null for none
  fill?: HexColor | null;
  children?: ReactNode;
};

// Convert the keys of a layout, which the keyboard reports in hundredths of a key unit
export function keyPhysicalAttrsToPositions(
  keys: KeyPhysicalAttrs[],
  renderKey: RenderLayoutKey
): KeyPosition[] {
  return keys.map((k, i) => ({
    x: k.x / 100,
    y: k.y / 100,
    width: k.width / 100,
    height: k.height / 100,
    r: (k.r || 0) / 100,
    rx: (k.rx || 0) / 100,
    ry: (k.ry || 0) / 100,
    children: <span></span>,
    ...renderKey(i),
  }));
}

const SmallLabel = ({ text }: { text: string }) => (
  <span className="text-xs text-center line-clamp-3 px-1">{text}</span>
);

// Label every key with what it does on a layer
export const renderLayerKey =
  (
    layer: Layer,
    behaviors: BehaviorMap,
    layers: NamedLayer[],
    dualFunctions: DualFunctionKeys | undefined
  ): RenderLayoutKey =>
  (index) => {
    const id = `${layer.id}-${index}`;
    const binding = layer.bindings[index];
    if (!binding) {
      return { id, header: "Unknown" };
    }

    const { tap, hold } = readDualFunction(binding, dualFunctions) ?? {};
    if (tap && hold) {
      const tapLabel = actionLabel(tap, behaviors, layers);
      const holdLabel = actionLabel(hold, behaviors, layers);

      return {
        id,
        corner: holdLabel,
        label: `Key ${index + 1}, tap ${tapLabel}, hold ${holdLabel}`,
        children:
          tap.behaviorId === KEY_PRESS_ID && !hasModifiers(tap.param1) ? (
            <HidUsageLabel hid_usage={tap.param1} />
          ) : (
            <SmallLabel text={tapLabel} />
          ),
      };
    }

    // The parameter is a slot number, which says nothing to the user
    if (slotOf(binding) !== undefined) {
      return {
        id,
        header: DUAL_FUNCTION_NAME,
        label: `Key ${index + 1}, ${DUAL_FUNCTION_NAME}`,
      };
    }

    const choice = choiceLabel(binding, behaviors);
    return {
      id,
      header: behaviors[binding.behaviorId]?.displayName || "Unknown",
      children: choice ? (
        <SmallLabel text={choice} />
      ) : (
        <HidUsageLabel hid_usage={binding.param1} />
      ),
    };
  };

// Label every key like renderLayerKey, and name the ones it leaves without a name for a screen reader
export function renderNamedLayerKey(
  layer: Layer,
  behaviors: BehaviorMap,
  layers: NamedLayer[],
  dualFunctions: DualFunctionKeys | undefined
) {
  const render = renderLayerKey(layer, behaviors, layers, dualFunctions);

  return (index: number) => {
    const binding = layer.bindings[index];
    const name = `Key ${index + 1}`;
    return {
      label: binding
        ? `${name}, ${bindingLabel(binding, behaviors, layers, dualFunctions)}`
        : name,
      // A dual-function key has a label of its own
      ...render(index),
    };
  };
}
