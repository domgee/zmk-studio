import {
  ErrorConditions,
  MetaError,
  NoResponseError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import {
  RestoreStatus,
  type RestoreWriteRequest,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { call_rpc } from "../rpc/logging";
import { type Backup, layerOrderToBytes } from "./format";

// Loading and saving everything takes longer than other requests
const COMMIT_TIMEOUT_MS = 30_000;

export type RestoreResult =
  | { kind: "answered"; status: RestoreStatus; feature: number; slot: number }
  // An error came before the commit was carried out, so nothing changed
  | { kind: "stopped"; error: unknown }
  // The commit was sent, and the keyboard gave no result for it
  | { kind: "unknown" };

const answered = (
  status: RestoreStatus,
  feature = 0,
  slot = 0
): RestoreResult => ({ kind: "answered", status, feature, slot });

const toChunks = (
  { features }: Backup,
  chunkBytes: number
): RestoreWriteRequest[] =>
  features.flatMap(({ id, records }) =>
    [...records].flatMap(([slot, record]) =>
      Array.from({ length: Math.ceil(record.length / chunkBytes) }, (_, i) => ({
        feature: id,
        slot,
        offset: i * chunkBytes,
        data: record.slice(i * chunkBytes, (i + 1) * chunkBytes),
      }))
    )
  );

// Send all records. Get the status that ended the restore early, or RESTORE_OK
async function sendRecords(
  conn: RpcConnection,
  chunks: RestoreWriteRequest[],
  onSent: (count: number) => void
): Promise<RestoreStatus> {
  const begin = await call_rpc(conn, { settings: { restoreBegin: true } });
  let status = begin.settings?.restoreBegin;

  for (
    let i = 0;
    i < chunks.length && status === RestoreStatus.RESTORE_OK;
    i++
  ) {
    const resp = await call_rpc(conn, {
      settings: { restoreWrite: chunks[i] },
    });
    status = resp.settings?.restoreWrite;
    onSent(i + 1);
  }

  if (status === undefined) {
    throw new NoResponseError();
  }

  return status;
}

async function commit(
  conn: RpcConnection,
  layerOrder: Uint8Array
): Promise<RestoreResult> {
  try {
    const resp = await call_rpc(
      conn,
      { settings: { restoreCommit: { layerOrder } } },
      { timeoutMs: COMMIT_TIMEOUT_MS }
    );
    const result = resp.settings?.restoreCommit;

    // Newer firmware can have a status that this app does not know
    if (result && result.status in RestoreStatus) {
      return answered(result.status, result.feature, result.slot);
    }
  } catch (error) {
    console.error("The restore gave no result", error);

    // A locked keyboard refuses the request before it does anything
    if (
      error instanceof MetaError &&
      error.condition === ErrorConditions.UNLOCK_REQUIRED
    ) {
      return { kind: "stopped", error };
    }
  }

  return { kind: "unknown" };
}

// Replace all settings of the keyboard and save them. Allow no edits meanwhile. The progress goes from 0 to 1
export async function restoreBackup(
  conn: RpcConnection,
  backup: Backup,
  chunkBytes: number,
  onProgress: (part: number) => void
): Promise<RestoreResult> {
  const chunks = toChunks(backup, chunkBytes);

  try {
    // Count the commit as one more step
    const status = await sendRecords(conn, chunks, (count) =>
      onProgress(count / (chunks.length + 1))
    );
    if (status !== RestoreStatus.RESTORE_OK) {
      return answered(status);
    }
  } catch (error) {
    return { kind: "stopped", error };
  }

  return await commit(conn, layerOrderToBytes(backup.layerOrder));
}

const TOUCHED = [
  RestoreStatus.RESTORE_OK,
  RestoreStatus.RESTORE_ERR_BUSY,
  RestoreStatus.RESTORE_ERR_SAVE_FAILED,
  RestoreStatus.RESTORE_ERR_NO_SPACE,
  RestoreStatus.RESTORE_ERR_NOT_SAVED,
  RestoreStatus.RESTORE_ERR_SAVE_UNKNOWN,
];

// Tell whether the keyboard got as far as loading settings, so what the app shows can be out of date
export const mayHaveChanged = (result: RestoreResult) =>
  result.kind === "unknown" ||
  (result.kind === "answered" && TOUCHED.includes(result.status));

// Tell whether the keyboard can have saved the backup, or lost what it had saved before, without saying so
export const isSaveUnknown = (result: RestoreResult) =>
  result.kind === "unknown" ||
  (result.kind === "answered" &&
    result.status === RestoreStatus.RESTORE_ERR_SAVE_UNKNOWN);
