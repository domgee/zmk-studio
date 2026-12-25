import type { Keymap } from "@zmkfirmware/zmk-studio-ts-client/keymap";

export interface NamedLayer {
  id: number;
  name: string;
}

// Get the layers in order. One without a name goes by its number
export const namedLayers = ({ layers }: Keymap): NamedLayer[] =>
  layers.map(({ id, name }, index) => ({
    id,
    name: name || index.toLocaleString(),
  }));

// Name a layer that something still refers to although it is not in the keymap
export const removedLayerName = (id: number) => `Removed layer ${id}`;
