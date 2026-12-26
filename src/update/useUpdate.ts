import { useCallback, useEffect, useRef, useState } from "react";
import type { RpcConnection } from "@zmkfirmware/zmk-studio-ts-client";
import type { RpcTransport } from "@zmkfirmware/zmk-studio-ts-client/transport/index";
import type { Info } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { WAIT_FOR_BACKUP_TEXT } from "../backup/texts";
import type { TransportFactory } from "../ConnectModal";
import { SETTINGS_HALF_ID } from "../device/restartHalf";
import { useNotices } from "../misc/Notices";
import { is_closed } from "../rpc/logging";
import { readFirmwareInfo } from "../tauri/firmware";
import type { AvailableDevice } from "../tauri/index";
import {
  backUpForUpdate,
  createScanner,
  readHalves,
  readInfoFast,
  restartForUpdate,
  writeHalf,
} from "./effects";
import type { BoardFirmware } from "./firmwareTypes";
import {
  CLOSED,
  type EffectResult,
  type FlowEffect,
  type FlowEvent,
  type FlowState,
  holdsEdits,
  isCopying,
  step,
  type UpdateMode,
} from "./flow";
import { type LastConnection, reconnect } from "./reconnect";
import { describeStart } from "./startScreen";
import { stoppedText, UPDATE_LOST_TEXT, WAIT_FOR_COPY_TEXT } from "./texts";
import { useStartChoices } from "./useStartChoices";

// The keyboard of a connection, and how the app reached it
export interface ConnectedKeyboard extends LastConnection {
  isWireless: boolean;
  serial: string;
}

export interface UpdateDeps {
  conn: RpcConnection | null;
  keyboard: ConnectedKeyboard | undefined;
  settingsInfo: Info | null | undefined;
  transports: TransportFactory[];
  // Connect when the keyboard has this serial number. Else close the connection and give undefined
  connect: (
    transport: RpcTransport,
    factory: TransportFactory,
    device: AvailableDevice,
    expectedSerial: string
  ) => Promise<RpcConnection | undefined>;
  // Close the connection on purpose
  disconnect: () => void;
  // Keep back the notices about connections that end
  setQuiet: (quiet: boolean) => void;
  // Refuse to leave the connection and the app until the returned function is called
  blockLeaving: (text: string) => () => void;
  // Refuse edits until the returned function is called
  hold: () => () => void;
  // Ask about unsaved changes. The answer comes through guardPassed or guardEnded
  askGuard: () => void;
  cancelGuard: () => void;
}

const blockText = (state: FlowState): string | undefined => {
  if (isCopying(state)) {
    return WAIT_FOR_COPY_TEXT;
  }

  return state.phase === "backup" && state.isReading
    ? WAIT_FOR_BACKUP_TEXT
    : undefined;
};

// Keep something taken for as long as the key stays the same. Without a key nothing is kept
function useKept() {
  const kept = useRef<{ key: string; release: () => void } | undefined>();

  return useCallback((key: string | undefined, take: () => () => void) => {
    if (kept.current?.key === key) {
      return;
    }

    kept.current?.release();
    kept.current = key === undefined ? undefined : { key, release: take() };
  }, []);
}

// Get the keyboards this app knows, with the firmware it carries for them
export function useBoards(): BoardFirmware[] {
  const { report } = useNotices();
  const [boards, setBoards] = useState<BoardFirmware[]>([]);

  useEffect(() => {
    let ignore = false;

    readFirmwareInfo().then(
      (found) => {
        if (!ignore) {
          setBoards(found);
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
  }, [report]);

  return boards;
}

// Run the firmware update. Ask flow.ts what to do, carry it out and tell it what came of it
export function useUpdate(boards: BoardFirmware[], deps: UpdateDeps) {
  const { conn, keyboard, settingsInfo } = deps;
  const { notify } = useNotices();
  const choices = useStartChoices(boards);

  const latest = useRef(deps);
  latest.current = deps;

  const [state, setState] = useState<FlowState>(CLOSED);
  // Know the state before React has rendered it
  const current = useRef<FlowState>(CLOSED);
  const timers = useRef(new Set<ReturnType<typeof setTimeout>>());
  const [scan] = useState(createScanner);
  // The connection of the running update, and the keyboard it began with
  const flowConn = useRef<RpcConnection | null>(null);
  const flowKeyboard = useRef<ConnectedKeyboard | undefined>();
  const keepHold = useKept();
  const keepBlock = useKept();

  const stopTimers = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current.clear();
  }, []);

  const closeConnection = () => {
    flowConn.current = null;
    latest.current.disconnect();
  };

  // Use the connection when the version of the keyboard can be read on it
  const connectAgain = async (
    timeoutMs: number,
    isStopped: () => boolean
  ): Promise<EffectResult> => {
    const last = flowKeyboard.current;
    if (!last) {
      return { type: "reconnectFailed" };
    }

    const found = await reconnect(last, timeoutMs, {
      transports: latest.current.transports,
      isStopped,
      open: async (transport, factory, device) => {
        const { connect } = latest.current;
        const rpc = await connect(transport, factory, device, last.serial);
        if (!rpc || isStopped()) {
          return undefined;
        }

        const info = await readInfoFast(rpc).catch(() => undefined);
        // Leave a connection alone that belongs to what the user did after a Cancel
        if (isStopped()) {
          return undefined;
        }

        if (info === undefined) {
          closeConnection();
          return undefined;
        }

        flowConn.current = rpc;
        return { firmware: info?.firmware };
      },
    });

    return found
      ? { type: "reconnected", firmware: found.firmware }
      : { type: "reconnectFailed" };
  };

  const dispatch = (event: FlowEvent) => {
    const before = current.current;
    const [after, effects] = step(before, event, { now: Date.now() });
    if (after !== before) {
      current.current = after;
      setState(after);
    }

    if (after.ticket !== before.ticket) {
      stopTimers();
    }

    // Do these before any effect, so nothing gets in between
    const block = blockText(after);
    keepBlock(block, () => latest.current.blockLeaving(block ?? ""));
    keepHold(holdsEdits(after) ? "hold" : undefined, latest.current.hold);

    if (after.phase === "closed" && before.phase !== "closed") {
      latest.current.setQuiet(false);
      flowConn.current = null;
    }

    effects.forEach((effect) => run(effect, after));
  };

  const run = (effect: FlowEffect, startedIn: FlowState) => {
    const { ticket } = startedIn;
    const isCurrent = () => current.current.ticket === ticket;

    const tell = (result: EffectResult | undefined) => {
      if (result && isCurrent()) {
        dispatch({ ...result, ticket });
      }
    };

    const tellLater = (
      delayMs: number,
      action: () => Promise<EffectResult>
    ) => {
      const timer = setTimeout(async () => {
        timers.current.delete(timer);
        tell(await action());
      }, delayMs);
      timers.current.add(timer);
    };

    switch (effect.kind) {
      case "tellLost":
        notify(UPDATE_LOST_TEXT);
        return;
      case "tellStopped":
        notify(stoppedText(effect.run));
        return;
      case "guard":
        latest.current.askGuard();
        return;
      case "cancelGuard":
        latest.current.cancelGuard();
        return;
      case "disconnect":
        closeConnection();
        return;
      case "reconnect":
        connectAgain(effect.timeoutMs, () => !isCurrent()).then(tell);
        return;
    }

    if (!("run" in startedIn)) {
      return;
    }

    const { plan } = startedIn.run;

    switch (effect.kind) {
      case "backup":
        backUp(tell, isCurrent);
        return;
      case "scan":
        tellLater(effect.delayMs, () => scan(plan));
        return;
      case "readInfo":
        tellLater(effect.delayMs, async () => {
          const result = await readHalves(flowConn.current);

          // Count a missing answer as no connection from here on
          if (isCurrent() && result.type === "infoRead" && !result.halves) {
            closeConnection();
          }

          return result;
        });
        return;
      case "restart":
        restartForUpdate(flowConn.current, plan, effect.half).then(tell);
        return;
      case "write":
        writeHalf(plan, effect.half, effect.driveId, (written, total) =>
          tell({ type: "progress", written, total })
        ).then(tell);
        return;
    }
  };

  // Tell the flow about an answer that is worth nothing without the connection
  const dispatchWhileConnected = (event: FlowEvent) => {
    const isAlive = !!flowConn.current && !is_closed(flowConn.current);
    dispatch(isAlive ? event : { type: "connectionLost" });
  };

  const backUp = async (
    tell: (result: EffectResult) => void,
    isCurrent: () => boolean
  ) => {
    const { ticket } = current.current;
    if (!flowConn.current) {
      dispatch({ type: "connectionLost" });
      return;
    }

    const result = await backUpForUpdate(
      flowConn.current,
      latest.current.settingsInfo,
      () => {
        tell({ type: "backupRead" });
        return isCurrent();
      }
    );

    if (result && isCurrent()) {
      dispatchWhileConnected({ ...result, ticket });
    }
  };

  // Tell the flow when its connection ends by itself
  useEffect(() => {
    if (flowConn.current && conn !== flowConn.current) {
      flowConn.current = null;
      dispatch({ type: "connectionLost" });
    }
  }, [conn]);

  useEffect(() => stopTimers, [stopTimers]);

  const open = (mode: UpdateMode) => {
    if (current.current.phase !== "closed" || (mode === "normal" && !conn)) {
      return;
    }

    choices.clear();
    flowConn.current = mode === "normal" ? conn : null;
    flowKeyboard.current = mode === "normal" ? keyboard : undefined;
    latest.current.setQuiet(true);
    dispatch({ type: "open", mode });
  };

  const start =
    state.phase === "start"
      ? describeStart({
          mode: state.mode,
          boards,
          info: settingsInfo,
          appHalf: SETTINGS_HALF_ID,
          isWireless: !!keyboard?.isWireless,
          chosen: choices.chosen,
          pickedBoard: choices.pickedBoard,
        })
      : undefined;

  return {
    state,
    isOpen: state.phase !== "closed",
    start,
    choices,
    open,
    update: () => {
      // The desktop side can hold another file while its panel is open
      if (start?.plan && !choices.isChoosing) {
        dispatch({ type: "update", plan: start.plan });
      }
    },
    chooseFile: () => {
      const { ticket } = current.current;
      return choices.chooseFile(
        start?.board,
        () => current.current.ticket === ticket
      );
    },
    confirm: () => dispatch({ type: "confirm" }),
    tryAgain: () => dispatch({ type: "tryAgain" }),
    otherHalfFirst: () => dispatch({ type: "otherHalfFirst" }),
    cancel: () => dispatch({ type: "cancel" }),
    // Stop without a word, since the app is closing
    leave: () => dispatch({ type: "leave" }),
    guardPassed: () => dispatchWhileConnected({ type: "guardPassed" }),
    guardEnded: () => {
      // The guard also ends after it has let the update go on
      if (current.current.phase === "guard") {
        dispatchWhileConnected({ type: "guardEnded" });
      }
    },
  };
}

export type Update = ReturnType<typeof useUpdate>;
