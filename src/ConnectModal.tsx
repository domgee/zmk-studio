import { useCallback, useEffect, useRef, useState } from "react";

import type { RpcTransport } from "@zmkfirmware/zmk-studio-ts-client/transport/index";
import type { AvailableDevice } from "./tauri/index";
import { Bluetooth, RefreshCw } from "lucide-react";
import { Key, ListBox, ListBoxItem, Selection } from "react-aria-components";
import { useModalRef } from "./misc/useModalRef";
import { GenericModal } from "./GenericModal";
import { NoticeList, useNotices } from "./misc/Notices";

export type TransportFactory = {
  label: string;
  isWireless?: boolean;
  pick_and_connect: {
    list: () => Promise<Array<AvailableDevice>>;
    connect: (dev: AvailableDevice) => Promise<RpcTransport>;
  };
};

export interface ConnectModalProps {
  open?: boolean;
  transports: TransportFactory[];
  // Called when an attempt starts, which ends the one before it
  onConnecting: () => void;
  // Called with the device the user chose and its transport
  onTransportCreated: (
    t: RpcTransport,
    factory: TransportFactory,
    device: AvailableDevice
  ) => void;
  // Called when the user wants to update a keyboard that does not connect
  onUpdateFirmware?: () => void;
}

function deviceList({
  open = false,
  transports,
  onConnecting,
  onTransportCreated,
  onUpdateFirmware,
}: ConnectModalProps) {
  const { report } = useNotices();
  const [devices, setDevices] = useState<
    Array<[TransportFactory, AvailableDevice]>
  >([]);
  const [selectedDev, setSelectedDev] = useState(new Set<Key>());
  const lastAttempt = useRef(0);
  const [refreshing, setRefreshing] = useState(false);

  async function LoadEm() {
    setRefreshing(true);
    let entries: Array<[TransportFactory, AvailableDevice]> = [];
    for (const t of transports) {
      let devices: AvailableDevice[];
      try {
        devices = await t.pick_and_connect.list();
      } catch (e) {
        // Keep the devices of the other transports
        report(e);
        continue;
      }

      entries.push(
        ...devices.map<[TransportFactory, AvailableDevice]>((d) => {
          return [t, d];
        })
      );
    }

    setDevices(entries);
    setRefreshing(false);
  }

  useEffect(() => {
    setSelectedDev(new Set());
    setDevices([]);

    if (open) {
      LoadEm();
    }
  }, [transports, open, setDevices]);

  const onRefresh = useCallback(() => {
    setSelectedDev(new Set());
    setDevices([]);

    LoadEm();
  }, [setDevices]);

  const onSelect = useCallback(
    async (keys: Selection) => {
      if (keys === "all") {
        return;
      }
      const dev = devices.find(([_t, d]) => keys.has(d.id));
      if (!dev) {
        return;
      }

      const [factory, device] = dev;
      const attempt = ++lastAttempt.current;
      const isReplaced = () => attempt !== lastAttempt.current;
      onConnecting();

      try {
        const transport = await factory.pick_and_connect.connect(device);

        if (isReplaced()) {
          transport.abortController.abort("Replaced");
        } else {
          onTransportCreated(transport, factory, device);
        }
      } catch (e) {
        // The user has already picked another device
        if (!isReplaced()) {
          report(e);
        }
      }
    },
    [devices, onConnecting, onTransportCreated, report]
  );

  // End a running attempt, so no connection opens during the update
  const updateFirmware = () => {
    lastAttempt.current++;
    onConnecting();
    onUpdateFirmware?.();
  };

  return (
    <div>
      <div className="grid grid-cols-[1fr_auto]">
        <label>Select A Device:</label>
        <button
          className="p-1 rounded hover:bg-base-300 disabled:bg-base-100 disabled:opacity-75"
          disabled={refreshing}
          onClick={onRefresh}
        >
          <RefreshCw
            className={`size-5 transition-transform ${
              refreshing ? "animate-spin" : ""
            }`}
          />
        </button>
      </div>
      <ListBox
        aria-label="Device"
        items={devices}
        onSelectionChange={onSelect}
        selectionMode="single"
        selectedKeys={selectedDev}
        className="flex flex-col gap-1 pt-1"
      >
        {([t, d]) => (
          <ListBoxItem
            className="grid grid-cols-[1em_1fr] rounded hover:bg-base-300 cursor-pointer px-1"
            id={d.id}
            aria-label={d.label}
          >
            {t.isWireless && (
              <Bluetooth className="w-4 justify-center content-center h-full" />
            )}
            <span className="col-start-2">{d.label}</span>
          </ListBoxItem>
        )}
      </ListBox>
      {onUpdateFirmware && (
        <button
          type="button"
          className="mt-4 rounded bg-base-200 hover:bg-base-300 px-3 py-2"
          onClick={updateFirmware}
        >
          Update firmware…
        </button>
      )}
    </div>
  );
}

export const ConnectModal = (props: ConnectModalProps) => {
  const dialog = useModalRef(props.open || false, false, false);

  return (
    <GenericModal ref={dialog} className="max-w-xl">
      <h1 className="text-xl">Welcome to ZMK Studio</h1>
      <NoticeList className="my-2" />
      {deviceList(props)}
    </GenericModal>
  );
};
