import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (event: { payload: unknown }) => void;

const listeners: Record<string, Listener> = {};
const ID = 7;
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
    invoke.mockResolvedValue(ID);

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
      listeners["connection_data"]({ payload: { id: ID, data: payload } });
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

    listeners["connection_data"]({ payload: { id: ID, data: [1, 2, 3] } });
    listeners["connection_disconnected"]({ payload: ID });

    expect((await reader.read()).value).toEqual(new Uint8Array([1, 2, 3]));
    expect((await reader.read()).done).toBe(true);
    expect(listeners).toEqual({});
  });

  it("ends a pending read and the native connection when it is aborted", async () => {
    const transport = await connect({ label: "Keyboard", id: "1" });
    const read = transport.readable.getReader().read();

    transport.abortController.abort();

    expect((await read).done).toBe(true);
    expect(invoke).toHaveBeenLastCalledWith("transport_close", { id: ID });
    expect(listeners).toEqual({});
  });

  it("ignores data and the end of an older connection", async () => {
    const transport = await connect({ label: "Keyboard", id: "1" });
    const reader = transport.readable.getReader();

    listeners["connection_data"]({ payload: { id: ID - 1, data: [9] } });
    listeners["connection_disconnected"]({ payload: ID - 1 });
    listeners["connection_data"]({ payload: { id: ID, data: [1] } });

    expect((await reader.read()).value).toEqual(new Uint8Array([1]));
  });

  it("sends with the id of its connection", async () => {
    const transport = await connect({ label: "Keyboard", id: "1" });

    await transport.writable.getWriter().write(new Uint8Array([1, 2]));

    expect(invoke).toHaveBeenLastCalledWith("transport_send_data", {
      id: ID,
      data: [1, 2],
    });
  });

  it("fails the write when the native side cannot send", async () => {
    const transport = await connect({ label: "Keyboard", id: "1" });
    invoke.mockRejectedValue("Not connected");

    const write = transport.writable.getWriter().write(new Uint8Array([1]));

    await expect(write).rejects.toBe("Not connected");
  });
});
