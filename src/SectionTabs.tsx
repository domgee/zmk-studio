import { useEffect } from "react";
import {
  FeatureId,
  type Info,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import {
  hasFeature,
  supportsDualFunction,
  supportsLed,
} from "./device/featureDetect";

export type Section = "keys" | "combos" | "dualFunction" | "leds";

export interface SectionTabsProps {
  settingsInfo: Info | null | undefined;
  selected: Section;
  onSelected: (section: Section) => void;
}

export const SectionTabs = ({
  settingsInfo,
  selected,
  onSelected,
}: SectionTabsProps) => {
  const sections: { id: Section; label: string }[] = [
    { id: "keys", label: "Keys" },
  ];

  if (hasFeature(settingsInfo, FeatureId.FEATURE_COMBOS)) {
    sections.push({ id: "combos", label: "Combos" });
  }

  if (supportsDualFunction(settingsInfo)) {
    sections.push({ id: "dualFunction", label: "Dual-function keys" });
  }

  if (supportsLed(settingsInfo)) {
    sections.push({ id: "leds", label: "LEDs" });
  }

  const isListed = sections.some((s) => s.id === selected);

  // Go back to the keys when the next keyboard lacks the feature
  useEffect(() => {
    if (!isListed) {
      onSelected("keys");
    }
  }, [isListed, onSelected]);

  return (
    <div role="tablist" className="flex gap-1 px-3 pb-1">
      {sections.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={id === selected}
          className="px-3 py-1 rounded hover:bg-base-300 aria-selected:bg-primary aria-selected:text-primary-content"
          onClick={() => onSelected(id)}
        >
          {label}
        </button>
      ))}
    </div>
  );
};
