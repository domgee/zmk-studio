// @vitest-environment jsdom
import { cleanup, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { HexColor } from "../misc/color";
import { Key } from "./Key";

const renderKey = (fill?: HexColor | null) => {
  render(
    <Key width={1} height={1} oneU={48} header="Shift" corner="A" fill={fill} />
  );
  return screen.getByRole("button");
};

describe("the colour of a key", () => {
  it("has labels that can be read on it", () => {
    const key = renderKey("#ffc800");

    expect(key.style.backgroundColor).toBe("rgb(255, 200, 0)");
    expect(key.style.color).toBe("rgb(0, 0, 0)");
    for (const text of ["Shift", "A"]) {
      expect(screen.getByText(text).className).not.toContain("text-base");
    }
  });

  it("shows black, no colour and a key outside the colours differently", () => {
    const faces = (["#000000", null, undefined] as const).map((fill) => {
      const key = renderKey(fill);
      const face = [
        key.style.backgroundColor,
        key.classList.contains("border-dashed"),
        key.classList.contains("bg-base-100"),
      ];
      cleanup();
      return face;
    });

    expect(faces).toEqual([
      ["rgb(0, 0, 0)", false, false],
      ["", true, false],
      ["", false, true],
    ]);
  });
});
