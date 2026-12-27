// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { FeatureId, Info } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { SectionTabs } from "./SectionTabs";
import { infoWithDualFunction, infoWithLed } from "./test/fakeKeyboard";

const withCombos = Info.fromPartial({
  features: [
    { id: FeatureId.FEATURE_KEYMAP },
    { id: FeatureId.FEATURE_COMBOS },
  ],
});
const withoutCombos = Info.fromPartial({
  features: [{ id: FeatureId.FEATURE_KEYMAP }],
});

const labels = () => screen.getAllByRole("tab").map((t) => t.textContent);

describe("SectionTabs", () => {
  it("lists combos only when the keyboard does", () => {
    const { rerender } = render(
      <SectionTabs
        settingsInfo={withCombos}
        selected="keys"
        onSelected={() => {}}
      />
    );
    expect(labels()).toEqual(["Keys", "Combos"]);

    for (const settingsInfo of [withoutCombos, null, undefined]) {
      rerender(
        <SectionTabs
          settingsInfo={settingsInfo}
          selected="keys"
          onSelected={() => {}}
        />
      );
      expect(labels()).toEqual(["Keys"]);
    }
  });

  it("lists the dual-function keys when the keyboard has them in a known format", () => {
    const info = infoWithDualFunction();
    const { rerender } = render(
      <SectionTabs settingsInfo={info} selected="keys" onSelected={() => {}} />
    );
    expect(labels()).toEqual(["Keys", "Combos", "Dual-function keys"]);

    info.features.at(-1)!.formatVersion = 2;
    rerender(
      <SectionTabs
        settingsInfo={{ ...info }}
        selected="keys"
        onSelected={() => {}}
      />
    );
    expect(labels()).toEqual(["Keys", "Combos"]);
  });

  it("lists the LEDs when the keyboard has them in a known format", () => {
    const info = infoWithLed();
    const { rerender } = render(
      <SectionTabs settingsInfo={info} selected="keys" onSelected={() => {}} />
    );
    expect(labels()).toEqual(["Keys", "Combos", "Dual-function keys", "LEDs"]);

    info.features.at(-1)!.formatVersion = 2;
    rerender(
      <SectionTabs
        settingsInfo={{ ...info }}
        selected="keys"
        onSelected={() => {}}
      />
    );
    expect(labels()).toEqual(["Keys", "Combos", "Dual-function keys"]);
  });

  it("selects a section and leaves one the keyboard lacks", () => {
    const onSelected = vi.fn();
    const { rerender } = render(
      <SectionTabs
        settingsInfo={withCombos}
        selected="keys"
        onSelected={onSelected}
      />
    );

    fireEvent.click(screen.getByText("Combos"));
    expect(onSelected).toHaveBeenLastCalledWith("combos");

    rerender(
      <SectionTabs
        settingsInfo={null}
        selected="combos"
        onSelected={onSelected}
      />
    );
    expect(onSelected).toHaveBeenLastCalledWith("keys");
  });
});
