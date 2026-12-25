import type { ReactNode } from "react";
import type {
  KeyPhysicalAttrs,
  Layer,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";
import type { BehaviorMap } from "../device/useDeviceData";
import { HidUsageLabel } from "./HidUsageLabel";
import type { KeyPosition } from "./PhysicalLayout";

// Give what to show on a key. The index is the key position
export type RenderLayoutKey = (index: number) => {
  id: string;
  header?: string;
  label?: string;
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

// Label every key with what it does on a layer
export const renderLayerKey =
  (layer: Layer, behaviors: BehaviorMap): RenderLayoutKey =>
  (index) => {
    const id = `${layer.id}-${index}`;
    const binding = layer.bindings[index];
    if (!binding) {
      return { id, header: "Unknown" };
    }

    return {
      id,
      header: behaviors[binding.behaviorId]?.displayName || "Unknown",
      children: <HidUsageLabel hid_usage={binding.param1} />,
    };
  };
