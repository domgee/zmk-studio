import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import {
  RestartResponse,
  type Half,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { UserError } from "../rpc/errors";
import { call_rpc } from "../rpc/logging";

// The half that answers the app and holds the settings
export const SETTINGS_HALF_ID = 0;

// Send the restart command. It only tells that the command was sent, since the half cannot confirm the restart
export async function restartHalf(
  conn: RpcConnection,
  { id, name }: Pick<Half, "id" | "name">
) {
  const resp = await call_rpc(conn, { settings: { restart: { half: id } } });

  switch (resp.settings?.restart) {
    case RestartResponse.RESTART_SENT:
      return;
    case RestartResponse.RESTART_ERR_NOT_CONNECTED:
      throw new UserError(
        `The ${name} half is not connected to the rest of the keyboard.`
      );
    default:
      throw new UserError(`The keyboard could not restart the ${name} half.`);
  }
}
