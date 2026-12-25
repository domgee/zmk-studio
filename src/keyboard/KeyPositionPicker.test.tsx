// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { KeyPhysicalAttrs } from "@zmkfirmware/zmk-studio-ts-client/keymap";
import { KeyPositionPicker } from "./KeyPositionPicker";

const layoutKeys = Array.from({ length: 5 }, (_, i) =>
  KeyPhysicalAttrs.fromPartial({ width: 100, height: 100, x: i * 100 })
);

function renderPicker(value: number[], max = 3) {
  const onChange = vi.fn();
  render(
    <KeyPositionPicker
      layoutKeys={layoutKeys}
      renderKey={(i) => ({ id: String(i), children: `key ${i}`, label: `Key ${i}, legend` })}
      value={value}
      max={max}
      note="Keys of layer Base"
      onChange={onChange}
    />
  );
  return onChange;
}

const clickKey = (index: number) =>
  fireEvent.click(screen.getByText(`key ${index}`));

describe("KeyPositionPicker", () => {
  it("adds a key in sorted order", () => {
    const onChange = renderPicker([1, 4]);

    clickKey(3);

    expect(onChange).toHaveBeenCalledWith([1, 3, 4]);
  });

  it("removes a selected key, also at the maximum", () => {
    const onChange = renderPicker([1, 3, 4]);

    clickKey(3);

    expect(onChange).toHaveBeenCalledWith([1, 4]);
  });

  it("refuses a key above the maximum", () => {
    const onChange = renderPicker([1, 3, 4]);

    clickKey(0);

    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByText("3 of 3 keys")).toBeTruthy();
  });

  it("tells which layer the keys belong to", () => {
    renderPicker([]);

    expect(screen.getByText("Keys of layer Base")).toBeTruthy();
  });

  it("marks the selected keys for a screen reader", () => {
    renderPicker([0, 2]);

    const pressed = screen
      .getAllByRole("button", { pressed: true })
      .map((key) => key.getAttribute("aria-label"));
    expect(pressed).toEqual(["Key 0, legend", "Key 2, legend"]);
    expect(screen.getAllByRole("button", { pressed: false })).toHaveLength(3);
  });

  it("highlights the selected keys", () => {
    renderPicker([0, 2]);

    const highlighted = layoutKeys.flatMap((_, i) =>
      screen
        .getByText(`key ${i}`)
        .closest("button")!
        .classList.contains("bg-primary")
        ? [i]
        : []
    );
    expect(highlighted).toEqual([0, 2]);
  });
});
