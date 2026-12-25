import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (event: { payload: Array<number> }) => void;

const listeners: Record<string, Listener> = {};
const invoke = vi.hoisted(() => vi.fn());

vi.mock("@tauri-apps/api/core", () => ({ invoke }));

vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn(async (name: string, cb: Listener) => {
    listeners[name] = cb;
    return () => delete listeners[name];
  }),
}));

import { connect } from "./ble";

describe("the Tauri BLE transport", () => {
  beforeEach(() => {
    invoke.mockReset();
    invoke.mockResolvedValue(7);

    for (const name of Object.keys(listeners)) {
      delete listeners[name];
    }
  });

  it("delivers every fragment of a burst, in order", async () => {
    const transport = await connect({ label: "Keyboard", id: "1" });
    const reader = transport.readable.getReader();

    // Dispatch in one turn with nobody reading, as a long response arrives
    const fragments = Array.from({ length: 30 }, (_, i) =>
      Array.from({ length: 20 }, () => i)
    );
    for (const payload of fragments) {
      listeners["connection_data"]({ payload });
    }

    const received: number[] = [];
    for (let i = 0; i < fragments.length; i++) {
      const { value } = await reader.read();
      received.push(...(value ?? []));
    }

    expect(received).toEqual(fragments.flat());
  });

  it("closes the stream when the device disconnects", async () => {
    const transport = await connect({ label: "Keyboard", id: "1" });
    const reader = transport.readable.getReader();

    listeners["connection_data"]({ payload: [1, 2, 3] });
    listeners["connection_disconnected"]({ payload: [] });

    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2, 3]));
    expect((await reader.read()).done).toBe(true);
    expect(listeners).toEqual({});
  });

  it("ends a pending read and the native connection when it is aborted", async () => {
    const transport = await connect({ label: "Keyboard", id: "1" });
    const read = transport.readable.getReader().read();

    transport.abortController.abort();

    expect((await read).done).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith("transport_close", { id: 7 });
    expect(listeners).toEqual({});
  });

  it("fails the write when the native side cannot send", async () => {
    const transport = await connect({ label: "Keyboard", id: "1" });
    invoke.mockRejectedValue("Not connected");

    const write = transport.writable.getWriter().write(new Uint8Array([1]));

    await expect(write).rejects.toBe("Not connected");
  });
});
