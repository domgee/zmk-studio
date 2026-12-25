import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  create_rpc_connection,
  ErrorConditions,
  MetaError,
  RpcTimeoutError,
} from "@zmkfirmware/zmk-studio-ts-client";
import { Request, Response } from "@zmkfirmware/zmk-studio-ts-client/studio";
import {
  get_decoder,
  get_encoder,
} from "@zmkfirmware/zmk-studio-ts-client/framing";
import { ConnectionClosedError, TransportError } from "./errors";
import { call_rpc, mark_closed, on_unusable } from "./logging";

const LOCK_STATE = { core: { getLockState: true } };

// Connect the real client to a keyboard that answers with what `answer` returns, or not at all
function connect_to(answer: (req: Request) => object | undefined) {
  const encoder = new TransformStream(get_encoder());
  const encoded = encoder.writable.getWriter();
  const decoder = new TransformStream(get_decoder());
  const requests: Request[] = [];

  decoder.readable.pipeTo(
    new WritableStream({
      write(chunk) {
        const req = Request.decode(chunk);
        requests.push(req);

        const requestResponse = answer(req);
        if (requestResponse) {
          encoded.write(
            Response.encode(
              Response.fromPartial({ requestResponse })
            ).finish()
          );
        }
      },
    })
  );

  const conn = create_rpc_connection({
    label: "Keyboard",
    abortController: new AbortController(),
    readable: encoder.readable,
    writable: decoder.writable,
  });

  return { conn, requests, encoded };
}

describe("call_rpc", () => {
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("returns the answer", async () => {
    const { conn } = connect_to(({ requestId }) => ({
      requestId,
      core: { getLockState: 1 },
    }));

    const resp = await call_rpc(conn, LOCK_STATE);

    expect(resp.core?.getLockState).toBe(1);
  });

  it("throws the error the keyboard answers", async () => {
    const { conn } = connect_to(({ requestId }) => ({
      requestId,
      meta: { simpleError: ErrorConditions.UNLOCK_REQUIRED },
    }));

    await expect(call_rpc(conn, LOCK_STATE)).rejects.toEqual(
      new MetaError(ErrorConditions.UNLOCK_REQUIRED)
    );
  });

  it("closes the connection on the first timeout and ignores the calls queued behind it", async () => {
    const { conn } = connect_to(({ requestId }) =>
      requestId === 0
        ? undefined
        : { requestId, core: { getLockState: 1 } }
    );
    const closed = vi.fn();
    on_unusable(conn, closed);

    const first = call_rpc(conn, LOCK_STATE, { timeoutMs: 20 });
    const queued = call_rpc(conn, LOCK_STATE, { timeoutMs: 20 });
    const results = await Promise.allSettled([first, queued]);

    expect(results.map((r) => r.status === "rejected" && r.reason)).toEqual([
      expect.any(RpcTimeoutError),
      expect.any(ConnectionClosedError),
    ]);
    expect(closed).toHaveBeenCalledTimes(1);
    await expect(call_rpc(conn, LOCK_STATE)).rejects.toBeInstanceOf(
      ConnectionClosedError
    );
  });

  it("closes the connection on the answer to another request", async () => {
    const { conn } = connect_to(({ requestId }) => ({
      requestId: requestId + 5,
      core: { getLockState: 1 },
    }));
    const closed = vi.fn();
    on_unusable(conn, closed);

    await expect(call_rpc(conn, LOCK_STATE)).rejects.toBeInstanceOf(
      TransportError
    );
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("closes the connection when its stream ends", async () => {
    const { conn, encoded } = connect_to(() => undefined);

    const closed = vi.fn();
    on_unusable(conn, closed);

    const call = call_rpc(conn, LOCK_STATE);
    await encoded.close();

    await expect(call).rejects.toBeInstanceOf(TransportError);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it("does not send on a connection that was closed", async () => {
    const { conn, requests } = connect_to(() => undefined);
    mark_closed(conn);

    await expect(call_rpc(conn, LOCK_STATE)).rejects.toBeInstanceOf(
      ConnectionClosedError
    );
    expect(requests).toEqual([]);
  });
});
