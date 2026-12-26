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
let abort: AbortController;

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
    found: reconnect(LAST, { transports, open, signal: abort.signal }),
  };
}

describe("reconnect", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    log = [];
    abort = new AbortController();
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

  it("ends at once between two rounds when it is stopped", async () => {
    const { found, open } = start(
      [factory("USB", () => [LAST.device])],
      () => undefined
    );
    await vi.advanceTimersByTimeAsync(1000);
    expect(open).toHaveBeenCalledTimes(1);

    abort.abort();

    expect(await found).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not connect when a list answers after it is stopped", async () => {
    let answer!: (devices: AvailableDevice[]) => void;
    const usb = factory("USB", () => []);
    usb.pick_and_connect.list = () => new Promise((r) => (answer = r));
    const { found } = start([usb], () => "ok");
    await vi.advanceTimersByTimeAsync(0);

    abort.abort();
    answer([LAST.device]);

    expect(await found).toBeUndefined();
    expect(log).toEqual([]);
  });

  it("asks no other transport when it is stopped during a list", async () => {
    let answer!: (devices: AvailableDevice[]) => void;
    const ble = factory("BLE", () => []);
    ble.pick_and_connect.list = () => new Promise((r) => (answer = r));
    const list = vi.fn(() => [LAST.device]);
    const { found } = start([ble, factory("USB", list)], () => "ok");
    await vi.advanceTimersByTimeAsync(0);

    abort.abort();
    answer([]);

    // Await no timer, since a pause would only end with the fake clock
    expect(await found).toBeUndefined();
    expect(list).not.toHaveBeenCalled();
  });

  it("does not pause when it is stopped during an attempt", async () => {
    const { found } = start([factory("USB", () => [LAST.device])], () => {
      abort.abort();
      return undefined;
    });
    await vi.advanceTimersByTimeAsync(1000);

    expect(vi.getTimerCount()).toBe(0);
    expect(await found).toBeUndefined();
  });

  it("closes a connection that opens after it is stopped, and does not go on", async () => {
    let finish!: (t: RpcTransport) => void;
    const usb = factory("USB", () => [LAST.device]);
    usb.pick_and_connect.connect = () => new Promise((r) => (finish = r));
    const { found, open } = start([usb], () => "ok");
    await vi.advanceTimersByTimeAsync(0);
    const late = {
      abortController: new AbortController(),
    } as RpcTransport;

    abort.abort();
    finish(late);

    expect(await found).toBeUndefined();
    expect(late.abortController.signal.aborted).toBe(true);
    expect(open).not.toHaveBeenCalled();
  });
});
