import {
  NoResponseError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import { toHex } from "../misc/hex";
import { call_rpc } from "../rpc/logging";

export interface DeviceInfo {
  name: string;
  // In hex. Empty when the keyboard has none
  serial: string;
}

export async function readDeviceInfo(conn: RpcConnection): Promise<DeviceInfo> {
  const resp = await call_rpc(conn, { core: { getDeviceInfo: true } });
  const info = resp.core?.getDeviceInfo;
  if (!info) {
    throw new NoResponseError();
  }

  return { name: info.name, serial: toHex(info.serialNumber) };
}
