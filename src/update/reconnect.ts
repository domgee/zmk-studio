import type { RpcTransport } from "@zmkfirmware/zmk-studio-ts-client/transport/index";
import type { TransportFactory } from "../ConnectModal";
import type { AvailableDevice } from "../tauri/index";

const ROUND_INTERVAL_MS = 2000;

// The connection the update began with
export interface LastConnection {
  // The label of the transport
  transport: string;
  device: AvailableDevice;
  // What the keyboard calls itself
  name: string;
}

export interface ReconnectDeps<T> {
  transports: TransportFactory[];
  // Use the transport when the same keyboard answers on it. Else close it and give undefined
  open: (
    transport: RpcTransport,
    factory: TransportFactory,
    device: AvailableDevice
  ) => Promise<T | undefined>;
  // Abort this when nobody waits anymore
  signal: AbortSignal;
}

type Candidate = [TransportFactory, AvailableDevice];

// Wait for the time, or until the signal is aborted
const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }

    const end = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", end);
      resolve();
    };
    const timer = setTimeout(end, ms);
    signal.addEventListener("abort", end);
  });

// List the devices that can be the keyboard, with the one used before first
async function listCandidates(
  { transport, device, name }: LastConnection,
  transports: TransportFactory[],
  signal: AbortSignal
): Promise<Candidate[]> {
  const candidates: Candidate[] = [];

  for (const factory of transports) {
    if (signal.aborted) {
      return [];
    }

    try {
      const devices = await factory.pick_and_connect.list();
      candidates.push(...devices.map<Candidate>((d) => [factory, d]));
    } catch (e) {
      // Keep the devices of the other transports
      console.warn("Failed to list the devices", e);
    }
  }

  const isUsedBefore = ([factory, { id }]: Candidate) =>
    factory.label === transport && id === device.id;
  const hasKnownLabel = ([, { label }]: Candidate) =>
    label === device.label || label === name;

  return [
    ...candidates.filter(isUsedBefore),
    ...candidates.filter((c) => !isUsedBefore(c) && hasKnownLabel(c)),
  ];
}

// Look for the keyboard and connect to it, one attempt at a time, until the signal is aborted. Get undefined then.
// A list or a connect that answers after that has no effect
export async function reconnect<T>(
  last: LastConnection,
  { transports, open, signal }: ReconnectDeps<T>
): Promise<T | undefined> {
  while (!signal.aborted) {
    const candidates = await listCandidates(last, transports, signal);

    for (const [factory, device] of candidates) {
      if (signal.aborted) {
        return undefined;
      }

      try {
        const transport = await factory.pick_and_connect.connect(device);

        if (signal.aborted) {
          transport.abortController.abort("Stopped");
          return undefined;
        }

        const opened = await open(transport, factory, device);
        if (opened !== undefined) {
          return opened;
        }
      } catch (e) {
        // The keyboard can still be starting
        console.warn("Failed to reconnect", e);
      }
    }

    await wait(ROUND_INTERVAL_MS, signal);
  }

  return undefined;
}
