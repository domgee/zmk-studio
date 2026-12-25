import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import type { RpcTransport } from "@zmkfirmware/zmk-studio-ts-client/transport/index";

// Wrap the connection the Rust side opened with this id in the streams of the ts-client
export async function create_transport(
  id: number,
  label: string
): Promise<RpcTransport> {
  const abortController = new AbortController();

  const writable = new WritableStream<Uint8Array>({
    async write(chunk) {
      await invoke("transport_send_data", { id, data: Array.from(chunk) });
    },
  });

  let controller!: ReadableStreamDefaultController<Uint8Array>;
  let closed = false;
  const unlisteners: UnlistenFn[] = [];

  const stop_listening = () => {
    closed = true;
    unlisteners.splice(0).forEach((unlisten) => unlisten());
  };

  const readable = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
    cancel: stop_listening,
  });

  // Close the stream so a pending read ends instead of waiting for its timeout
  const close = () => {
    if (!closed) {
      stop_listening();
      controller.close();
    }
  };

  const add_listener = async <T>(name: string, listener: (payload: T) => void) => {
    const unlisten = await listen<T>(name, ({ payload }) => listener(payload));

    // Drop a listener that was registered after the connection had ended
    if (closed) {
      unlisten();
    } else {
      unlisteners.push(unlisten);
    }
  };

  // Enqueue without awaiting anything, since a second fragment can arrive during an await and must not be lost
  await add_listener<{ id: number; data: number[] }>(
    "connection_data",
    (payload) => {
      if (!closed && payload.id === id) {
        controller.enqueue(new Uint8Array(payload.data));
      }
    }
  );

  await add_listener<number>("connection_disconnected", (endedId) => {
    if (endedId === id) {
      close();
    }
  });

  abortController.signal.addEventListener(
    "abort",
    () => {
      close();
      invoke("transport_close", { id }).catch((e) =>
        console.warn("Failed to close the transport", e)
      );
    },
    { once: true }
  );

  return { label, abortController, readable, writable };
}
