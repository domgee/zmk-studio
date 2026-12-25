import {
  ErrorConditions,
  MetaError,
  NoResponseError,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import { readSettingsInfo } from "../device/featureDetect";
import { call_rpc } from "../rpc/logging";

// Ask the keyboard for unsaved changes. Without the settings service a change the keyboard told about before counts too
export async function readUnsavedChanges(
  conn: RpcConnection,
  getLastKnown: () => boolean
): Promise<boolean> {
  // Prefer the settings service, since it also answers while the keyboard is locked and covers every change
  const info = await readSettingsInfo(conn);
  if (info) {
    return info.unsaved;
  }

  try {
    const resp = await call_rpc(conn, {
      keymap: { checkUnsavedChanges: true },
    });
    const unsaved = resp.keymap?.checkUnsavedChanges;
    if (unsaved === undefined) {
      throw new NoResponseError();
    }

    return unsaved || getLastKnown();
  } catch (e) {
    if (
      e instanceof MetaError &&
      e.condition === ErrorConditions.UNLOCK_REQUIRED
    ) {
      return getLastKnown();
    }

    throw e;
  }
}
