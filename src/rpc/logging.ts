import {
  call_rpc as inner_call_rpc,
  MetaError,
  NoResponseError,
  Request,
  RequestResponse,
  RpcConnection,
  RpcTimeoutError,
} from "@zmkfirmware/zmk-studio-ts-client";
import { ConnectionClosedError, isConnectionGone, TransportError } from "./errors";

const closed_connections = new WeakSet<RpcConnection>();
const unusable_handlers = new WeakMap<RpcConnection, (e: Error) => void>();

// Refuse further calls on this connection and ignore the results of calls still queued
export function mark_closed(conn: RpcConnection) {
  closed_connections.add(conn);
}

export const is_closed = (conn: RpcConnection): boolean =>
  closed_connections.has(conn);

// Set what closes the connection when a request gets no answer, the answer to another request or a broken stream
export function on_unusable(conn: RpcConnection, handler: (e: Error) => void) {
  unusable_handlers.set(conn, handler);
}

function to_error(e: unknown): Error {
  if (
    e instanceof MetaError ||
    e instanceof NoResponseError ||
    e instanceof RpcTimeoutError
  ) {
    return e;
  }

  return new TransportError(e);
}

export async function call_rpc(
  conn: RpcConnection,
  req: Omit<Request, "requestId">,
  opts?: { timeoutMs?: number }
): Promise<RequestResponse> {
  if (closed_connections.has(conn)) {
    throw new ConnectionClosedError();
  }

  console.log("RPC Request", req);

  let resp: RequestResponse;
  try {
    resp = await inner_call_rpc(conn, req, opts);
  } catch (e) {
    console.error("RPC Error", e);

    if (closed_connections.has(conn)) {
      throw new ConnectionClosedError();
    }

    const error = to_error(e);

    // Close at once, since a late answer would be read by the next request and a broken stream does not recover
    if (isConnectionGone(error)) {
      mark_closed(conn);
      unusable_handlers.get(conn)?.(error);
    }

    throw error;
  }

  if (closed_connections.has(conn)) {
    throw new ConnectionClosedError();
  }

  console.log("RPC Response", resp);
  return resp;
}
