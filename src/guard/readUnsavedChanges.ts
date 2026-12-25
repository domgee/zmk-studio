import {
  MetaError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import { readSettingsInfo } from "../device/featureDetect";
import { call_rpc } from "../rpc/logging";

// Ask the keyboard for unsaved changes. A refused question gives the last known state, and a lost connection throws
export async function readUnsavedChanges(
  conn: RpcConnection,
  lastKnown: boolean
): Promise<boolean> {
  try {
    // Prefer the settings service, since it also answers while the keyboard is locked
    const info = await readSettingsInfo(conn);
    if (info) {
      return info.unsaved;
    }

    const resp = await call_rpc(conn, {
      keymap: { checkUnsavedChanges: true },
    });
    return resp.keymap?.checkUnsavedChanges ?? lastKnown;
  } catch (e) {
    if (e instanceof MetaError) {
      return lastKnown;
    }

    throw e;
  }
}
