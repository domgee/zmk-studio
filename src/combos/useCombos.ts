import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import {
  ClearSlotResponse,
  FeatureId,
  type Info,
  ReadSlotsStatus,
  WriteSlotResponse,
} from "@zmkfirmware/zmk-studio-ts-client/settings";
import { useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { ConnectionClosedError, UserError } from "../rpc/errors";
import { LockStateContext } from "../rpc/LockStateContext";
import { call_rpc } from "../rpc/logging";
import {
  CLEAR_ERROR_TEXT,
  toComboSlots,
  toRequest,
  writeErrorText,
  type Combo,
  type ComboSlots,
} from "./model";

async function readCombos(
  conn: RpcConnection,
  slotCount: number
): Promise<ComboSlots> {
  const resp = await call_rpc(conn, {
    settings: {
      readSlots: {
        feature: FeatureId.FEATURE_COMBOS,
        start: 0,
        count: slotCount,
      },
    },
  });

  const read = resp.settings?.readSlots;
  if (read?.status !== ReadSlotsStatus.READ_OK) {
    throw new UserError("The combos could not be read from the keyboard.");
  }

  return toComboSlots(read.slots, slotCount);
}

// Hold the combos of the keyboard. They are undefined until they are read, and when the keyboard lacks the feature
export function useCombos(settingsInfo: Info | null | undefined) {
  const connection = useContext(ConnectionContext);
  const lockState = useContext(LockStateContext);
  const { report } = useNotices();
  const [combos, setCombosState] = useState<ComboSlots | undefined>(undefined);
  const latest = useRef(combos);

  const slotCount =
    settingsInfo?.features.find((f) => f.id === FeatureId.FEATURE_COMBOS)
      ?.slotCount ?? 0;

  const setCombos = useCallback((value: ComboSlots | undefined) => {
    latest.current = value;
    setCombosState(value);
  }, []);

  // Get the combos with every finished edit, also before React has rendered it
  const getCombos = useCallback(() => latest.current, []);

  useEffect(() => {
    setCombos(undefined);

    if (
      !connection.conn ||
      slotCount === 0 ||
      lockState !== LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED
    ) {
      return;
    }

    let ignore = false;

    readCombos(connection.conn, slotCount).then(
      (read) => {
        if (!ignore) {
          setCombos(read);
        }
      },
      (e) => {
        if (!ignore) {
          report(e);
        }
      }
    );

    return () => {
      ignore = true;
    };
  }, [connection, lockState, slotCount, setCombos, report]);

  // Read the combos again after a change that the keyboard may have carried over to them
  const refreshCombos = useCallback(async () => {
    if (!connection.conn || slotCount === 0) {
      return;
    }

    setCombos(await readCombos(connection.conn, slotCount));
  }, [connection, slotCount, setCombos]);

  // Put a combo in a slot, or free the slot without one
  const setCombo = useCallback(
    async (slot: number, combo: Combo | undefined) => {
      if (!connection.conn) {
        throw new ConnectionClosedError();
      }

      const resp = await call_rpc(connection.conn, {
        settings: toRequest(slot, combo),
      });

      if (combo) {
        const status = resp.settings?.writeSlot;
        if (status !== WriteSlotResponse.WRITE_OK) {
          throw new UserError(writeErrorText(status));
        }
      } else if (resp.settings?.clearSlot !== ClearSlotResponse.CLEAR_OK) {
        throw new UserError(CLEAR_ERROR_TEXT);
      }

      setCombos(latest.current?.map((c, i) => (i === slot ? combo : c)));
    },
    [connection, setCombos]
  );

  return { combos, getCombos, setCombo, refreshCombos };
}
