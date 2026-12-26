import {
  PhysicalLayout,
  Keymap as KeymapMsg,
} from "@zmkfirmware/zmk-studio-ts-client/keymap";

import type { BehaviorMap } from "../device/useDeviceData";
import type { DualFunctionKeys } from "../dualFunction/model";
import {
  LayoutZoom,
  PhysicalLayout as PhysicalLayoutComp,
} from "./PhysicalLayout";
import {
  keyPhysicalAttrsToPositions,
  renderLayerKey,
} from "./layoutKeyPositions";
import { namedLayers } from "./namedLayers";

export interface KeymapProps {
  layout: PhysicalLayout;
  keymap: KeymapMsg;
  behaviors: BehaviorMap;
  dualFunctions: DualFunctionKeys | undefined;
  scale: LayoutZoom;
  selectedLayerIndex: number;
  selectedKeyPosition: number | undefined;
  onKeyPositionClicked: (keyPosition: number) => void;
}

export const Keymap = ({
  layout,
  keymap,
  behaviors,
  dualFunctions,
  scale,
  selectedLayerIndex,
  selectedKeyPosition,
  onKeyPositionClicked,
}: KeymapProps) => {
  if (!keymap.layers[selectedLayerIndex]) {
    return <></>;
  }

  const positions = keyPhysicalAttrsToPositions(
    layout.keys,
    renderLayerKey(
      keymap.layers[selectedLayerIndex],
      behaviors,
      namedLayers(keymap),
      dualFunctions
    )
  );

  return (
    <PhysicalLayoutComp
      positions={positions}
      oneU={48}
      hoverZoom={true}
      zoom={scale}
      selectedPosition={selectedKeyPosition}
      onPositionClicked={onKeyPositionClicked}
    />
  );
};
