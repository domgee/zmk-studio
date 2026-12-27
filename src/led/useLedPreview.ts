import { useContext, useEffect, useMemo } from "react";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import {
  type Info,
  LedPreviewResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { supportsLed } from "../device/featureDetect";
import { useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { isConnectionGone, UserError } from "../rpc/errors";
import { LockStateContext } from "../rpc/LockStateContext";
import { call_rpc } from "../rpc/logging";

const STOP_ATTEMPTS = 2;

export interface LedPreview {
  // End what an earlier app can have left on the LEDs. Only the first call does something, and not when a layer is shown already
  endEarlier: () => void;
  // Show a layer on the LEDs in place of the one before it
  show: (layerId: number) => void;
  // End the preview and wait until the keyboard has answered. Without a preview nothing is sent
  stop: () => Promise<void>;
  // Stop for good, since the app leaves the keyboard. Nothing is shown after it
  leave: () => Promise<void>;
  // Tell that the keyboard ended the preview itself
  ended: () => void;
  // Tell that the keyboard may have ended the preview itself
  mayHaveEnded: () => void;
}

// Null stands for no preview
type Target = number | null;

async function send(conn: RpcConnection, target: Target) {
  const resp = await call_rpc(conn, {
    settings: {
      ledPreview: { active: target !== null, layerId: target ?? 0 },
    },
  });

  if (resp.settings?.ledPreview !== LedPreviewResponse.LED_PREVIEW_OK) {
    throw new UserError("The keyboard could not show this layer on its LEDs.");
  }
}

// Send one request at a time, and only for what is wanted by then
export function createLedPreview(
  conn: RpcConnection,
  report: (e: unknown) => void
): LedPreview {
  let wanted: Target = null;
  // What the keyboard shows, or undefined when that is not known
  let shown: Target | undefined = null;
  // Goes up with every request and with everything that makes its answer worthless
  let ticket = 0;
  let running: Promise<void> | undefined;
  let hasLeft = false;
  let hasEndedEarlier = false;

  const run = async () => {
    let failedStops = 0;

    try {
      while (shown !== wanted) {
        const target = wanted;
        const own = ++ticket;

        try {
          if (target !== null) {
            failedStops = 0;
          }

          await send(conn, target);
          if (own === ticket) {
            shown = target;
          }
        } catch (e) {
          if (isConnectionGone(e)) {
            return;
          }

          if (own !== ticket) {
            continue;
          }

          if (target === null) {
            // The keyboard may still show the layer, so let a later stop try again
            shown = undefined;
            failedStops++;
            if (failedStops >= STOP_ATTEMPTS && wanted === null) {
              return;
            }

            continue;
          }

          // Do not ask again, but still end what the keyboard may show
          shown = target;
          if (wanted === target) {
            report(e);
          }
        }
      }
    } finally {
      running = undefined;
    }
  };

  const update = (target: Target) => {
    wanted = target;
    if (!running && shown !== wanted) {
      running = run();
    }
  };

  const stop = async () => {
    update(null);
    await running;
  };

  return {
    endEarlier: () => {
      if (hasEndedEarlier) {
        return;
      }

      hasEndedEarlier = true;
      if (!running && shown === null) {
        shown = undefined;
        update(null);
      }
    },

    show: (layerId) => {
      if (!hasLeft) {
        update(layerId);
      }
    },

    stop,

    leave: async () => {
      hasLeft = true;
      await stop();
    },

    ended: () => {
      ticket++;
      wanted = null;
      shown = null;
    },

    mayHaveEnded: () => {
      ticket++;
      wanted = null;
      if (running || shown !== null) {
        shown = undefined;
      }
    },
  };
}

// Hold the preview of the connected keyboard, so leaving the connection can end it too
export function useLedPreview(
  settingsInfo: Info | null | undefined
): LedPreview | undefined {
  const connection = useContext(ConnectionContext);
  const lockState = useContext(LockStateContext);
  const { report } = useNotices();

  const { conn } = connection;
  const ledPreview = useMemo(
    () => (conn ? createLedPreview(conn, report) : undefined),
    [conn, report]
  );

  // Expect a new request after the keyboard loaded other settings, once its layers are read again
  useEffect(() => ledPreview?.mayHaveEnded(), [connection, ledPreview]);

  useEffect(() => {
    if (lockState !== LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED) {
      ledPreview?.ended();
    }
  }, [ledPreview, lockState]);

  // Do this in the app, since the keyboard cannot see over USB that another app has connected
  const isSupported = supportsLed(settingsInfo);
  useEffect(() => {
    if (
      isSupported &&
      lockState === LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED
    ) {
      ledPreview?.endEarlier();
    }
  }, [isSupported, ledPreview, lockState]);

  return ledPreview;
}

// Show a layer on the LEDs for as long as the caller is on the screen. The layer is known only while the keyboard is unlocked
export function useShownLayer(
  ledPreview: LedPreview | undefined,
  layerId: number | undefined
) {
  useEffect(() => {
    if (layerId !== undefined) {
      ledPreview?.show(layerId);
    }
  }, [ledPreview, layerId]);

  useEffect(
    () => () => {
      ledPreview?.stop();
    },
    [ledPreview]
  );
}
