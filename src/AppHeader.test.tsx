// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import { UsbState, type Half } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { AppHeader } from "./AppHeader";
import { ConnectionContext } from "./rpc/ConnectionContext";
import { LockStateContext } from "./rpc/LockStateContext";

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

  it("blocks a restore of the stock settings while the header is busy", async () => {
    const header = (busy: boolean) => (
      <ConnectionContext.Provider value={{ conn: {} as RpcConnection }}>
        <LockStateContext.Provider
          value={LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED}
        >
          <AppHeader connectedDeviceLabel="Keyboard" busy={busy} />
        </LockStateContext.Provider>
      </ConnectionContext.Provider>
    );
    const { rerender } = render(header(true));
    await act(async () => {
      fireEvent.click(screen.getByText("Keyboard"));
    });
    const item = screen.getByRole("menuitem", {
      name: "Restore Stock Settings",
    });
    expect(item.getAttribute("aria-disabled")).toBe("true");

    rerender(header(false));
    await act(async () => {
      fireEvent.click(item);
    });
    const confirm = screen.getByRole<HTMLButtonElement>("button", {
      name: "Restore Stock Settings",
    });
    expect(confirm.disabled).toBe(false);

    rerender(header(true));
    expect(confirm.disabled).toBe(true);
  });

  it.each([
    ["a firmware that can make backups", { canBackUp: true }, null],
    ["a firmware that cannot", { canBackUp: false }, "true"],
    ["a busy header", { canBackUp: true, busy: true }, "true"],
  ])("has the backup items for %s", async (_name, props, disabled) => {
    await openMenu(props);

    const item = (name: string) => screen.getByRole("menuitem", { name });
    const items = [
      item("Back up…"),
      item("Restore from backup…"),
      item("Backup folder…"),
    ];

    expect(items.map((i) => i.getAttribute("aria-disabled"))).toEqual([
      disabled,
      disabled,
      null,
    ]);
  });

  it.each([
    ["also for a firmware without backups", { canBackUp: false }, null],
    ["not while the header is busy", { busy: true }, "true"],
  ])("offers the firmware update %s", async (_name, props, disabled) => {
    const onUpdateFirmware = vi.fn();
    await openMenu({ ...props, onUpdateFirmware });
    const item = screen.getByRole("menuitem", { name: "Firmware update…" });

    fireEvent.click(item);

    expect(item.getAttribute("aria-disabled")).toBe(disabled);
    expect(onUpdateFirmware).toHaveBeenCalledTimes(disabled ? 0 : 1);
  });

  it("asks for fresh states when it opens", async () => {
    const onMenuOpened = vi.fn();
    await openMenu({ onMenuOpened });

    expect(onMenuOpened).toHaveBeenCalledTimes(1);
  });
});
