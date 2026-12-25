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
      renderKey={(i) => ({ id: String(i), children: `key ${i}` })}
      value={value}
      max={max}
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
