import type { NamedLayer } from "../keyboard/namedLayers";

export interface LedLayerListProps {
  layers: NamedLayer[];
  selectedIndex: number;
  onSelected: (index: number) => void;
}

// Choose the layer to paint. Layers are added, moved and renamed with the keys
export const LedLayerList = ({
  layers,
  selectedIndex,
  onSelected,
}: LedLayerListProps) => (
  <div className="flex flex-col gap-2 min-h-0 h-full">
    <h2>Layers</h2>
    <ul
      aria-label="Layers"
      className="flex flex-col gap-1 min-h-0 overflow-y-auto"
    >
      {layers.map(({ id, name }, index) => (
        <li key={id}>
          <button
            type="button"
            aria-current={index === selectedIndex}
            className="w-full px-2 py-1 text-left rounded hover:bg-base-300 aria-[current=true]:bg-primary aria-[current=true]:text-primary-content"
            onClick={() => onSelected(index)}
          >
            {name}
          </button>
        </li>
      ))}
    </ul>
  </div>
);
