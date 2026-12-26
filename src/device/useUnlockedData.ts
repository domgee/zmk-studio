import { useCallback, useContext, useEffect, useRef, useState } from "react";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import { LockState } from "@zmkfirmware/zmk-studio-ts-client/core";
import { useNotices } from "../misc/Notices";
import { ConnectionContext } from "../rpc/ConnectionContext";
import { LockStateContext } from "../rpc/LockStateContext";

// Hold settings that the keyboard gives only while it is unlocked. They are undefined until they are read, and without a read function
export function useUnlockedData<T>(
  read: ((conn: RpcConnection) => Promise<T>) | undefined
) {
  const connection = useContext(ConnectionContext);
  const lockState = useContext(LockStateContext);
  const { report } = useNotices();

  // Keep the data in a ref too, so a queued write sees what the one before it left behind
  const [data, setDataState] = useState<T | undefined>();
  const latest = useRef(data);
  const [failed, setFailed] = useState(false);
  const newestRead = useRef(0);

  const setData = useCallback((value: T | undefined) => {
    latest.current = value;
    setDataState(value);
  }, []);

  const refresh = useCallback(async () => {
    const id = ++newestRead.current;
    setData(undefined);
    setFailed(false);

    if (
      !connection.conn ||
      !read ||
      lockState !== LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED
    ) {
      return;
    }

    try {
      const value = await read(connection.conn);
      if (id === newestRead.current) {
        setData(value);
      }
    } catch (e) {
      if (id === newestRead.current) {
        setFailed(true);
        report(e);
      }
    }
  }, [connection, lockState, read, setData, report]);

  useEffect(() => {
    refresh();

    return () => {
      newestRead.current++;
    };
  }, [refresh]);

  return { data, latest, setData, failed, refresh };
}
