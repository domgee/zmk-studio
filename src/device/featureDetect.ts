import {
  ErrorConditions,
  MetaError,
  NoResponseError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import {
  FeatureId,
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

// Tell whether the firmware has every feature in the format this app knows
const supportsAll = (
  info: Info | null | undefined,
  ids: FeatureId[],
  formatVersion: number
) =>
  ids.every((id) =>
    info?.features.some((f) => f.id === id && f.formatVersion === formatVersion)
  );

const DUAL_FUNCTION_FORMAT = 1;
const LED_FORMAT = 1;

// Tell whether the firmware has dual-function keys and their options in the format this app knows
export const supportsDualFunction = (
  info: Info | null | undefined
): info is Info =>
  supportsAll(
    info,
    [
      FeatureId.FEATURE_KEY_ACTIONS,
      FeatureId.FEATURE_HOLD_TAP_GLOBAL,
      FeatureId.FEATURE_HOLD_TAP_POSITIONS,
    ],
    DUAL_FUNCTION_FORMAT
  );

export const LED_FEATURES = [
  FeatureId.FEATURE_LED_COLORS,
  FeatureId.FEATURE_LED_PALETTE,
  FeatureId.FEATURE_LED_OPTIONS,
];

export const supportsLed = (info: Info | null | undefined): info is Info =>
  supportsAll(info, LED_FEATURES, LED_FORMAT);

export const slotCountOf = (
  info: Info | null | undefined,
  id: FeatureId
): number => info?.features.find((f) => f.id === id)?.slotCount ?? 0;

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
