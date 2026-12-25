import {
  ErrorConditions,
  MetaError,
  NoResponseError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import type {
  FeatureId,
  Info,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { call_rpc } from "../rpc/logging";

// Get what the keyboard's settings service reports, or null when the firmware has no such service
export async function readSettingsInfo(
  conn: RpcConnection
): Promise<Info | null> {
  try {
    const resp = await call_rpc(conn, { settings: { getInfo: true } });
    const info = resp.settings?.getInfo;
    if (!info) {
      throw new NoResponseError();
    }

    return info;
  } catch (e) {
    if (
      e instanceof MetaError &&
      e.condition === ErrorConditions.RPC_NOT_FOUND
    ) {
      return null;
    }

    throw e;
  }
}

export function hasFeature(
  info: Info | null | undefined,
  id: FeatureId
): boolean {
  return !!info?.features.some((f) => f.id === id);
}
