// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { BehaviorParametersPicker } from "./BehaviorParametersPicker";

const layerTap = [
  {
    param1: [{ name: "Layer", layerId: {} }],
    param2: [{ name: "Profile", range: { min: 0, max: 4 } }],
  },
];
const layers = [
  { id: 0, name: "Base" },
  { id: 5, name: "Nav" },
];

function renderPicker(layerId: number) {
  const onParam1Changed = vi.fn();
  render(
    <BehaviorParametersPicker
      metadata={layerTap}
      param1={layerId}
      param2={3}
      layers={layers}
      onParam1Changed={onParam1Changed}
      onParam2Changed={vi.fn()}
    />
  );

  return { onParam1Changed, select: screen.getByRole<HTMLSelectElement>("combobox") };
}

const options = (select: HTMLSelectElement) =>
  [...select.options].map((o) => o.textContent);

it("shows a removed layer by its id, with the second parameter, until another one is picked", () => {
  const { onParam1Changed, select } = renderPicker(7);

  expect(select.value).toBe("7");
  expect(options(select)).toEqual(["Removed layer 7", "Base", "Nav"]);
  expect(screen.getByRole<HTMLInputElement>("spinbutton").value).toBe("3");
  expect(screen.getByRole<HTMLInputElement>("spinbutton").disabled).toBe(true);

  fireEvent.change(select, { target: { value: "0" } });
  expect(onParam1Changed).toHaveBeenCalledWith(0);
});

it("lists only the layers of the keymap otherwise", () => {
  expect(options(renderPicker(5).select)).toEqual(["Base", "Nav"]);
  expect(screen.getByRole<HTMLInputElement>("spinbutton").disabled).toBe(false);
});
