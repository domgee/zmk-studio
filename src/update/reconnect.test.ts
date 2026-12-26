import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RpcTransport } from "@zmkfirmware/zmk-studio-ts-client/transport/index";
import type { TransportFactory } from "../ConnectModal";
import type { AvailableDevice } from "../tauri/index";
import { reconnect } from "./reconnect";

const LAST = {
  transport: "USB",
  device: { id: "port 1", label: "Port" },
  name: "Keyboard",
};

// Tell when an attempt starts and ends, so overlaps show
let log: string[];
let isStopped: boolean;

const factory = (
  label: string,
  devices: () => AvailableDevice[]
): TransportFactory => ({
  label,
  pick_and_connect: {
    list: async () => devices(),
    connect: async (device) => {
      log.push(`connect ${label} ${device.id}`);
      return {
        label: device.label,
        abortController: new AbortController(),
      } as RpcTransport;
    },
  },
});

function start(
  transports: TransportFactory[],
  answer: (device: AvailableDevice) => string | undefined
) {
  const open = vi.fn(
    async (_t: RpcTransport, _f: TransportFactory, device: AvailableDevice) => {
      await new Promise((r) => setTimeout(r, 100));
      log.push(`end ${device.id}`);
      return answer(device);
    }
  );

  return {
    open,
    found: reconnect(LAST, 60_000, {
      transports,
      open,
      isStopped: () => isStopped,
    }),
  };
}

describe("reconnect", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    log = [];
    isStopped = false;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("tries the device used before first, then those with a known label, one at a time", async () => {
    const { found } = start(
      [
        factory("BLE", () => [
          { id: "ble", label: "Keyboard" },
          { id: "other", label: "Mouse" },
        ]),
        factory("USB", () => [
          { id: "port 2", label: "Port" },
          { id: "port 1", label: "Port" },
        ]),
      ],
      ({ id }) => (id === "port 2" ? "same keyboard" : undefined)
    );
    await vi.advanceTimersByTimeAsync(1000);

    expect(await found).toBe("same keyboard");
    expect(log).toEqual([
      "connect USB port 1",
      "end port 1",
      "connect BLE ble",
      "end ble",
      "connect USB port 2",
      "end port 2",
    ]);
  });

  it("keeps looking until the keyboard is there, also when a transport fails", async () => {
    let devices: AvailableDevice[] = [];
    const broken = factory("BLE", () => {
      throw new Error("Off");
    });
    const { found } = start([broken, factory("USB", () => devices)], () => "ok");
    await vi.advanceTimersByTimeAsync(5000);
    expect(log).toEqual([]);

    devices = [LAST.device];
    await vi.advanceTimersByTimeAsync(3000);

    expect(await found).toBe("ok");
  });

  it("gives up after the time", async () => {
    const { found, open } = start(
      [factory("USB", () => [LAST.device])],
      () => undefined
    );

    await vi.advanceTimersByTimeAsync(63_000);

    expect(await found).toBeUndefined();
    const attempts = open.mock.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(open).toHaveBeenCalledTimes(attempts);
  });

  it("closes a connection that opens after a Cancel, and does not go on", async () => {
    let finish!: (t: RpcTransport) => void;
    const usb = factory("USB", () => [LAST.device]);
    usb.pick_and_connect.connect = () => new Promise((r) => (finish = r));
    const { found, open } = start([usb], () => "ok");
    await vi.advanceTimersByTimeAsync(0);
    const late = {
      abortController: new AbortController(),
    } as RpcTransport;

    isStopped = true;
    finish(late);

    expect(await found).toBeUndefined();
    expect(late.abortController.signal.aborted).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });
});
