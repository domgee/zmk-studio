import { AppHeader } from "./AppHeader";

import {
  create_rpc_connection,
  type RequestResponse,
  type RpcConnection,
} from "@zmkfirmware/zmk-studio-ts-client";
import { call_rpc, mark_closed, on_unusable } from "./rpc/logging";
import {
  LOST_CONNECTION_TEXT,
  noFirstAnswerText,
  errorText,
  saveErrorText,
  UserError,
} from "./rpc/errors";

import type { Notification } from "@zmkfirmware/zmk-studio-ts-client/studio";
import { ConnectionState, ConnectionContext } from "./rpc/ConnectionContext";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { ConnectModal, TransportFactory } from "./ConnectModal";

import type { RpcTransport } from "@zmkfirmware/zmk-studio-ts-client/transport/index";
import {
  connect as tauri_ble_connect,
  list_devices as ble_list_devices,
} from "./tauri/ble";
import {
  connect as tauri_serial_connect,
  list_devices as serial_list_devices,
} from "./tauri/serial";
import type { AvailableDevice } from "./tauri/index";
import { RestoreDialog } from "./backup/RestoreDialog";
import { useBackup } from "./backup/useBackup";
import { CombosSection } from "./combos/CombosSection";
import { TimingSection } from "./dualFunction/TimingSection";
import { LedSection } from "./led/LedSection";
import Keyboard from "./keyboard/Keyboard";
import { DeviceProvider, useDevice } from "./device/DeviceContext";
import { SectionTabs, type Section } from "./SectionTabs";
import { UndoRedoContext, useUndoRedo, type UndoRedo } from "./undoRedo";
import { usePub, useSub } from "./usePubSub";
import {
  type GetDeviceInfoResponse,
  LockState,
} from "@zmkfirmware/zmk-studio-ts-client/core";
import type { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { getBackupSupport, isStorageBroken } from "./device/featureDetect";
import { RestartDialog } from "./device/RestartDialog";
import { StorageWarning } from "./device/StorageWarning";
import { restartHalf, SETTINGS_HALF_ID } from "./device/restartHalf";
import { readUnsavedChanges } from "./guard/readUnsavedChanges";
import { UnsavedChangesDialog } from "./guard/UnsavedChangesDialog";
import type { GuardAction } from "./guard/unsavedGuard";
import { useLeaveBlock } from "./guard/useLeaveBlock";
import { useUnsavedGuard } from "./guard/useUnsavedGuard";
import { LockStateContext } from "./rpc/LockStateContext";
import { UnlockModal } from "./UnlockModal";
import { AppFooter } from "./AppFooter";
import { AboutModal } from "./AboutModal";
import { LicenseNoticeModal } from "./misc/LicenseNoticeModal";
import { NoticeList, NoticesProvider, useNotices } from "./misc/Notices";
import { toHex } from "./misc/hex";
import { FirmwareNotice } from "./update/FirmwareNotice";
import { UpdateDialog } from "./update/UpdateDialog";
import {
  type ConnectedKeyboard,
  useBoards,
  useUpdate,
} from "./update/useUpdate";

const TRANSPORTS: TransportFactory[] = [
  {
    label: "BLE",
    isWireless: true,
    pick_and_connect: {
      connect: tauri_ble_connect,
      list: ble_list_devices,
    },
  },
  {
    label: "USB",
    pick_and_connect: {
      connect: tauri_serial_connect,
      list: serial_list_devices,
    },
  },
];

// Pass on notifications until the stream ends, which it does when the connection closes
async function listen_for_notifications(
  notification_stream: ReadableStream<Notification>
): Promise<void> {
  let reader = notification_stream.getReader();
  let pub = usePub();

  while (true) {
    let { done, value } = await reader.read();
    if (done) {
      return;
    }

    if (!value) {
      continue;
    }

    console.log("Notification", value);
    pub("rpc_notification", value);

    const subsystem = Object.entries(value).find(([_k, v]) => v !== undefined);
    if (!subsystem) {
      continue;
    }

    const [subId, subData] = subsystem;
    const event = Object.entries(subData).find(([_k, v]) => v !== undefined);
    if (!event) {
      continue;
    }

    const [eventName, eventData] = event;
    pub(["rpc_notification", subId, eventName].join("."), eventData);
  }
}

// Allow for a slow Bluetooth link, but do not leave the user waiting for a keyboard that sends its answers elsewhere
const FIRST_ANSWER_TIMEOUT_MS = 3000;

const END_PREVIEW_LIMIT_MS = 500;

function useKeyboardConnection() {
  const { notify } = useNotices();
  const [conn, setConn] = useState<ConnectionState>({ conn: null });
  const [keyboard, setKeyboard] = useState<ConnectedKeyboard | undefined>(
    undefined
  );
  const endCurrent = useRef<((message?: string) => void) | null>(null);
  const isQuiet = useRef(false);

  // Get the connection, or undefined when the keyboard does not answer or has another serial number than the expected one
  const connect = useCallback(
    async (
      transport: RpcTransport,
      factory: TransportFactory,
      device: AvailableDevice,
      expectedSerial?: string
    ): Promise<RpcConnection | undefined> => {
      endCurrent.current?.();

      const isWireless = !!factory.isWireless;

      const abort = new AbortController();
      const rpc = create_rpc_connection(transport, { signal: abort.signal });

      let ended = false;
      const end = (message?: string) => {
        if (ended) {
          return;
        }

        ended = true;
        mark_closed(rpc);
        abort.abort("Connection closed");
        // Abort the transport directly too, since a stuck write can keep the streams from ending
        transport.abortController.abort("Connection closed");

        if (endCurrent.current === end) {
          endCurrent.current = null;
          setKeyboard(undefined);
          setConn({ conn: null });
        }

        if (message && !isQuiet.current) {
          notify(message);
        }
      };
      endCurrent.current = end;

      listen_for_notifications(rpc.notification_readable)
        .catch((e) => console.log("Notifications ended", e))
        .then(() => end(LOST_CONNECTION_TEXT));

      let info: GetDeviceInfoResponse | undefined;
      try {
        const resp = await call_rpc(
          rpc,
          { core: { getDeviceInfo: true } },
          { timeoutMs: FIRST_ANSWER_TIMEOUT_MS }
        );
        info = resp.core?.getDeviceInfo;
      } catch (e) {
        console.error("Failed first RPC call", e);
      }

      if (info === undefined) {
        end(noFirstAnswerText(isWireless));
        return undefined;
      }

      if (ended) {
        return undefined;
      }

      const serial = toHex(info.serialNumber);
      if (expectedSerial !== undefined && serial !== expectedSerial) {
        end();
        return undefined;
      }

      on_unusable(rpc, (e) => end(errorText(e)));
      setKeyboard({
        name: info.name,
        serial,
        transport: factory.label,
        device,
        isWireless,
      });
      setConn({ conn: rpc });
      return rpc;
    },
    [notify]
  );

  // Close without a message, for a connection the user or the app ends on purpose
  const disconnect = useCallback(() => endCurrent.current?.(), []);

  // Make every part read its data from the keyboard again
  const reload = useCallback(
    () => setConn((old) => (old.conn ? { conn: old.conn } : old)),
    []
  );

  // Keep back the messages about connections that end
  const setQuiet = useCallback((quiet: boolean) => {
    isQuiet.current = quiet;
  }, []);

  return { conn, keyboard, connect, disconnect, reload, setQuiet };
}

function Studio() {
  const { report } = useNotices();
  const connection = useKeyboardConnection();
  const { conn } = connection;
  const undoRedo = useUndoRedo(report);
  const { reset } = undoRedo;

  const [lockState, setLockState] = useState<LockState>(
    LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED
  );

  useSub("rpc_notification.core.lockStateChanged", (ls) => {
    setLockState(ls);
  });

  useEffect(() => {
    if (!conn.conn) {
      reset();
      setLockState(LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED);
      return;
    }

    async function updateLockState(rpc: RpcConnection) {
      try {
        const resp = await call_rpc(rpc, { core: { getLockState: true } });

        setLockState(
          resp.core?.getLockState ||
            LockState.ZMK_STUDIO_CORE_LOCK_STATE_LOCKED
        );
      } catch (e) {
        report(e);
      }
    }

    updateLockState(conn.conn);
  }, [conn, reset, report]);

  return (
    <ConnectionContext.Provider value={conn}>
      <LockStateContext.Provider value={lockState}>
        <UndoRedoContext.Provider value={undoRedo}>
          <DeviceProvider>
            <Workspace connection={connection} undoRedo={undoRedo} />
          </DeviceProvider>
        </UndoRedoContext.Provider>
      </LockStateContext.Provider>
    </ConnectionContext.Provider>
  );
}

interface WorkspaceProps {
  connection: ReturnType<typeof useKeyboardConnection>;
  undoRedo: UndoRedo;
}

function Workspace({ connection, undoRedo }: WorkspaceProps) {
  const { conn, keyboard, connect, disconnect, reload, setQuiet } = connection;
  const { reset, idle, hold, isHeld } = undoRedo;
  const { notify, report } = useNotices();
  const lockState = useContext(LockStateContext);
  const {
    settingsInfo,
    refreshInfo,
    unsaved,
    getUnsaved,
    markSaved,
    ledPreview,
  } = useDevice();
  const [section, setSection] = useState<Section>("keys");
  const [restartHalfId, setRestartHalfId] = useState<number | undefined>(
    undefined
  );
  // The last connection on which the user tried to restore the stock settings
  const [restoreTriedOn, setRestoreTriedOn] = useState<RpcConnection | null>(
    null
  );
  // Keep this for every later connection, since a restore without an answer often ends the connection too
  const [saveUnknown, setSaveUnknown] = useState(false);
  const [showAbout, setShowAbout] = useState(false);
  const [showLicenseNotice, setShowLicenseNotice] = useState(false);

  // Read the info again after a request that can change the state of the storage
  const readInfoAgain = useCallback(async () => {
    try {
      return await refreshInfo();
    } catch (e) {
      report(e);
      return null;
    }
  }, [refreshInfo, report]);

  const save = useCallback(async () => {
    await idle();

    if (!conn.conn) {
      return;
    }

    let resp: RequestResponse;
    let info: Info | null;
    try {
      resp = await call_rpc(conn.conn, { keymap: { saveChanges: true } });
    } finally {
      // A failed save can leave the storage unusable
      info = await readInfoAgain();
    }

    if (!resp.keymap?.saveChanges?.ok) {
      throw new UserError(
        saveErrorText(resp.keymap?.saveChanges?.err, info?.storageState)
      );
    }

    markSaved();
  }, [conn, idle, readInfoAgain, markSaved]);

  const discard = useCallback(async () => {
    await idle();

    if (!conn.conn) {
      return;
    }

    const resp = await call_rpc(conn.conn, {
      keymap: { discardChanges: true },
    });
    if (!resp.keymap?.discardChanges) {
      throw new UserError("The keyboard could not discard the changes.");
    }

    markSaved();
    reset();
    reload();
  }, [conn, idle, markSaved, reset, reload]);

  const resetSettings = useCallback(async () => {
    await idle();

    if (!conn.conn) {
      return;
    }

    setRestoreTriedOn(conn.conn);

    let resp: RequestResponse;
    try {
      resp = await call_rpc(conn.conn, { core: { resetSettings: true } });
    } catch (e) {
      await readInfoAgain();
      throw e;
    }

    // Read everything again after a failure too, since the keyboard can have restored a part
    reset();
    reload();

    if (!resp.core?.resetSettings) {
      throw new UserError("The keyboard could not restore its stock settings.");
    }

    markSaved();
  }, [conn, idle, readInfoAgain, markSaved, reset, reload]);

  const startOver = useCallback(() => {
    reset();
    reload();
  }, [reset, reload]);

  const { block, mayLeave: isUnblocked } = useLeaveBlock();

  const {
    question: restoreQuestion,
    answerRestore,
    backUp,
    restoreFromFile,
    changeBackupFolder,
    dropResults,
  } = useBackup({
    conn: conn.conn,
    idle,
    blockLeaving: block,
    isLeaving: () => guard.getState().phase !== "idle",
    readInfoAgain,
    startOver,
    onSaveUnknown: () => setSaveUnknown(true),
  });

  const boards = useBoards();
  const update = useUpdate(boards, {
    conn: conn.conn,
    keyboard,
    settingsInfo,
    transports: TRANSPORTS,
    connect,
    disconnect: () => {
      dropResults();
      disconnect();
    },
    setQuiet,
    blockLeaving: block,
    hold,
    askGuard: () => {
      const stop = guard.subscribe(() => {
        if (guard.getState().phase === "idle") {
          stop();
          update.guardEnded();
        }
      });

      guard.request({ kind: "update" });

      // The guard refuses at once while something else is in the way
      if (guard.getState().phase === "idle") {
        stop();
        update.guardEnded();
      }
    },
    cancelGuard: () => guard.cancelUpdate(),
  });

  // Tell whether the user can leave now. Take a restore back that only waits for the user's answer
  const mayLeave = () => {
    answerRestore(false);
    return isUnblocked();
  };

  // Refuse edits until the request is answered, since a later one would be saved or lost with it unseen
  const runExclusive = async (request: () => Promise<void>) => {
    if (isHeld()) {
      return;
    }

    const release = hold();
    try {
      await request();
    } catch (e) {
      report(e);
    } finally {
      release();
    }
  };

  // Ask again for the next keyboard instead of opening the dialog for it
  useEffect(() => {
    if (!conn.conn) {
      setRestartHalfId(undefined);
    }
  }, [conn]);

  const findHalf = (id: number | undefined) =>
    settingsInfo?.halves.find((h) => h.id === id);

  const restart = async (id: number) => {
    const half = findHalf(id);
    if (!conn.conn || !half) {
      return;
    }

    await restartHalf(conn.conn, half);

    const sent = `Restart command sent to the ${half.name} half.`;
    if (id === SETTINGS_HALF_ID) {
      dropResults();
      // Close first, so the restart is not reported as a lost connection
      disconnect();
      notify(`${sent} This connection closes now.`);
    } else {
      notify(sent);
    }
  };

  // Give the LEDs back before the connection ends, unless the keyboard does not answer.
  // The layers can still be read again after a Discard, which must not start the preview again
  const endPreview = () =>
    Promise.race([
      ledPreview?.leave(),
      new Promise((resolve) => setTimeout(resolve, END_PREVIEW_LIMIT_MS)),
    ]);

  const proceed = async (action: GuardAction) => {
    switch (action.kind) {
      case "close":
      case "quit":
        dropResults();
        // Keep a firmware copy from starting while the window closes
        update.leave();
        await endPreview();
        await getCurrentWindow().destroy();
        break;
      case "disconnect":
        dropResults();
        await endPreview();
        disconnect();
        break;
      case "restart":
        await restart(action.half);
        break;
      case "update":
        update.guardPassed();
        break;
    }
  };

  const { guard, state: guardState } = useUnsavedGuard(
    {
      mayLeave,
      hold,
      idle,
      hasUnsavedChanges: async () =>
        !!conn.conn && (await readUnsavedChanges(conn.conn, getUnsaved)),
      save,
      discard,
      proceed,
      report,
    },
    !!conn.conn
  );

  return (
    <>
      <UnlockModal
        suspended={
          update.isOpen ||
          guardState.phase === "asking" ||
          guardState.phase === "working"
        }
      />
      <UnsavedChangesDialog
        state={guardState}
        locked={lockState !== LockState.ZMK_STUDIO_CORE_LOCK_STATE_UNLOCKED}
        storageBroken={isStorageBroken(settingsInfo)}
        onChoice={guard.choose}
      />
      <RestartDialog
        half={findHalf(restartHalfId)}
        onConfirm={({ id }) => {
          setRestartHalfId(undefined);
          guard.request({ kind: "restart", half: id });
        }}
        onCancel={() => setRestartHalfId(undefined)}
      />
      <RestoreDialog question={restoreQuestion} onAnswer={answerRestore} />
      <ConnectModal
        open={!conn.conn && !update.isOpen}
        transports={TRANSPORTS}
        onConnecting={disconnect}
        onTransportCreated={connect}
        onUpdateFirmware={() => update.open("rescue")}
      />
      <UpdateDialog update={update} />
      <AboutModal
        open={showAbout}
        lastApplyUs={settingsInfo?.lastApplyUs}
        onClose={() => setShowAbout(false)}
      />
      <LicenseNoticeModal
        open={showLicenseNotice}
        onClose={() => setShowLicenseNotice(false)}
      />
      <NoticeList className="fixed bottom-10 right-2 z-20 max-w-sm" />
      <div className="bg-base-100 text-base-content h-full max-h-[100vh] w-full max-w-[100vw] inline-grid grid-cols-[auto] grid-rows-[auto_auto_1fr_auto] overflow-hidden">
        <AppHeader
          connectedDeviceLabel={keyboard?.name}
          unsaved={unsaved}
          busy={undoRedo.held}
          canUndo={undoRedo.canUndo}
          canRedo={undoRedo.canRedo}
          onUndo={undoRedo.undo}
          onRedo={undoRedo.redo}
          onSave={() => runExclusive(save)}
          onDiscard={() => runExclusive(discard)}
          onDisconnect={() => guard.request({ kind: "disconnect" })}
          onResetSettings={() => runExclusive(resetSettings)}
          canBackUp={!!getBackupSupport(settingsInfo)}
          onBackUp={() => runExclusive(backUp)}
          onRestoreBackup={() => runExclusive(restoreFromFile)}
          onChangeBackupFolder={changeBackupFolder}
          onUpdateFirmware={() => update.open("normal")}
          halves={settingsInfo?.halves}
          onRestart={({ id }) => mayLeave() && setRestartHalfId(id)}
          onMenuOpened={() => {
            // Send nothing between the requests that keep edits out
            if (!isHeld()) {
              refreshInfo().catch(report);
            }
          }}
        />
        <div>
          <SectionTabs
            settingsInfo={settingsInfo}
            selected={section}
            onSelected={setSection}
          />
          <StorageWarning
            settingsInfo={settingsInfo}
            savedSettingsUnsure={
              saveUnknown || (!!conn.conn && restoreTriedOn === conn.conn)
            }
          />
          <FirmwareNotice
            boards={boards}
            info={settingsInfo}
            busy={undoRedo.held}
            onUpdate={() => update.open("normal")}
          />
        </div>
        <div
          className={`grid grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)] min-w-0 min-h-0 ${
            undoRedo.held ? "opacity-50" : ""
          }`}
          aria-disabled={undoRedo.held}
          // React 18 has no type for this attribute
          {...(undoRedo.held ? { inert: "" } : {})}
        >
          {section === "keys" && <Keyboard />}
          {section === "combos" && <CombosSection />}
          {section === "dualFunction" && <TimingSection />}
          {section === "leds" && <LedSection />}
        </div>
        <AppFooter
          noSettingsService={settingsInfo === null}
          onShowAbout={() => setShowAbout(true)}
          onShowLicenseNotice={() => setShowLicenseNotice(true)}
        />
      </div>
    </>
  );
}

function App() {
  return (
    <NoticesProvider>
      <Studio />
    </NoticesProvider>
  );
}

export default App;
