// @vitest-environment jsdom
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { RpcTransport } from "@zmkfirmware/zmk-studio-ts-client/transport/index";
import { NoticeList, NoticesProvider } from "./misc/Notices";
import { ConnectModal, type TransportFactory } from "./ConnectModal";

const transport = (label: string) =>
  ({ label, abortController: new AbortController() }) as RpcTransport;

async function setUp() {
  let finishSlow!: (t: RpcTransport) => void;
  let failSlow!: (e: unknown) => void;
  const slow = new Promise<RpcTransport>((resolve, reject) => {
    finishSlow = resolve;
    failSlow = reject;
  });
  const quickTransport = transport("Quick");
  const factory = (
    label: string,
    connect: () => Promise<RpcTransport>
  ): TransportFactory => ({
    label,
    pick_and_connect: { list: async () => [{ id: label, label }], connect },
  });
  const transports = [
    factory("Slow", () => slow),
    factory("Quick", async () => quickTransport),
  ];
  const onConnecting = vi.fn();
  const onTransportCreated = vi.fn();
  const onUpdateFirmware = vi.fn();

  await act(async () => {
    render(
      <NoticesProvider>
        <NoticeList className="test-notices" />
        <ConnectModal
          open
          transports={transports}
          onConnecting={onConnecting}
          onTransportCreated={onTransportCreated}
          onUpdateFirmware={onUpdateFirmware}
        />
      </NoticesProvider>
    );
  });

  // Pick the second device while the first attempt is still running
  for (const label of ["Slow", "Quick"]) {
    await act(async () => {
      fireEvent.click(screen.getByText(label));
    });
  }

  expect(onConnecting).toHaveBeenCalledTimes(2);
  return {
    finishSlow,
    failSlow,
    onConnecting,
    onTransportCreated,
    onUpdateFirmware,
    quickTransport,
  };
}

describe("ConnectModal", () => {
  it("closes an attempt that finishes after a newer one", async () => {
    const { finishSlow, onTransportCreated, quickTransport } = await setUp();
    const late = transport("Slow");

    await act(async () => finishSlow(late));

    expect(onTransportCreated.mock.calls).toEqual([
      [
        quickTransport,
        expect.objectContaining({ label: "Quick" }),
        { id: "Quick", label: "Quick" },
      ],
    ]);
    expect(late.abortController.signal.aborted).toBe(true);
    expect(quickTransport.abortController.signal.aborted).toBe(false);
  });

  it("ends a running attempt before it opens the firmware update", async () => {
    const { finishSlow, onConnecting, onTransportCreated, onUpdateFirmware } =
      await setUp();
    onTransportCreated.mockClear();
    const late = transport("Slow");
    await act(async () => {
      fireEvent.click(screen.getByText("Slow"));
    });

    await act(async () => {
      fireEvent.click(screen.getByText("Update firmware…"));
    });
    await act(async () => finishSlow(late));

    expect(onUpdateFirmware).toHaveBeenCalledTimes(1);
    expect(onConnecting).toHaveBeenCalledTimes(4);
    expect(onTransportCreated).not.toHaveBeenCalled();
    expect(late.abortController.signal.aborted).toBe(true);
  });

  it("does not show the error of an attempt that was replaced", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { failSlow } = await setUp();

    await act(async () => failSlow("The connection attempt was replaced"));

    expect(screen.queryByText(/replaced/)).toBeNull();
  });
});
