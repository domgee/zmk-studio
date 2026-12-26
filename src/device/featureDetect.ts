import {
  ErrorConditions,
  MetaError,
  NoResponseError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import {
  type FeatureId,
  type Info,
  StorageState,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { call_rpc } from "../rpc/logging";

// Get what the keyboard's settings service reports, or null when the firmware has no such service
export async function readSettingsInfo(
  conn: RpcConnection,
  opts?: { timeoutMs: number }
): Promise<Info | null> {
  try {
    const resp = await call_rpc(conn, { settings: { getInfo: true } }, opts);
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

// Get what a backup and a restore need from the firmware, or undefined when it can do neither.
// Require a board id, since a backup could go to another keyboard model without it
export function getBackupSupport(
  info: Info | null | undefined
): { board: string; chunkBytes: number } | undefined {
  const board = info?.firmware?.board;
  const chunkBytes = info?.limits?.recordChunkBytes;

  return board && chunkBytes ? { board, chunkBytes } : undefined;
}

// Tell whether the keyboard reports that it can neither read nor save its settings
export const isStorageBroken = (info: Info | null | undefined): info is Info =>
  !!info && info.storageState !== StorageState.STORAGE_READY;
