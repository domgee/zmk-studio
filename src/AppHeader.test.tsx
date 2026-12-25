// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { UsbState, type Half } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { AppHeader } from "./AppHeader";

const half = (id: number, name: string, connected: boolean): Half => ({
  id,
  name,
  connected,
  canRestart: true,
  usb: UsbState.USB_UNKNOWN,
});

async function openMenu(props: Parameters<typeof AppHeader>[0]) {
  render(<AppHeader connectedDeviceLabel="Keyboard" {...props} />);
  await act(async () => {
    fireEvent.click(screen.getByText("Keyboard"));
  });
}

const restartItems = () =>
  screen
    .getAllByRole("menuitem")
    .filter((item) => item.textContent?.startsWith("Restart"));

describe("the device menu", () => {
  it("lists a restart per half the keyboard reports", async () => {
    const onRestart = vi.fn();
    const halves = [half(0, "Left", true), half(1, "Right", false)];
    await openMenu({ halves, onRestart });

    expect(
      restartItems().map((i) => [i.textContent, i.getAttribute("aria-disabled")])
    ).toEqual([
      ["Restart Left half to bootloader", null],
      ["Restart Right half to bootloader", "true"],
    ]);

    fireEvent.click(restartItems()[0]);
    expect(onRestart).toHaveBeenCalledWith(halves[0]);
  });

  it("has no restart without the settings service", async () => {
    await openMenu({ halves: undefined });

    expect(restartItems()).toEqual([]);
  });

  it("asks for fresh states when it opens", async () => {
    const onMenuOpened = vi.fn();
    await openMenu({ onMenuOpened });

    expect(onMenuOpened).toHaveBeenCalledTimes(1);
  });
});
