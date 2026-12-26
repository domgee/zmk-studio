// Decide what the firmware update does next. This is a pure function of the state and an event, and useUpdate.ts runs the effects.
// The halves, their order and which one talks to the app all come from the plan
import type {
  BoardFirmware,
  DriveScan,
  FirmwareIdentity,
  FirmwareWriteResult,
} from "./firmwareTypes";

const SCAN_INTERVAL_MS = 1000;
const INFO_INTERVAL_MS = 2000;
// A half that restarts is listed as connected until the keyboard notices that it is gone
const DRIVE_OWNER_TIMEOUT_MS = 10_000;
const DRIVE_APPEARS_TIMEOUT_MS = 15_000;
const DRIVE_GONE_TIMEOUT_MS = 10_000;
const DRIVE_GONE_AFTER_FAILURE_TIMEOUT_MS = 5000;
// A drive that was seen longer ago can be gone by now
const DRIVE_SEEN_MS = 3000;
// The copy reports its progress several times a second
const COPY_STALLED_TIMEOUT_MS = 60_000;
const HALF_BACK_TIMEOUT_MS = 30_000;
// Without a gap, connected can come from the cable between the halves and proves nothing
const CONNECTED_WITHOUT_GAP_MS = 10_000;
const RECONNECT_TIMEOUT_MS = 60_000;

// A rescue has no connection. It starts only from the connect screen
export type UpdateMode = "normal" | "rescue";

// What the user agreed to with the Update button
export interface Plan {
  mode: UpdateMode;
  board: BoardFirmware;
  // The half that talks to the app and reports its version
  appHalf: number;
  target: FirmwareIdentity;
  // Install the file the user chose instead of the firmware in the app
  useChosen: boolean;
  isOlder: boolean;
  // The half that talks to the app has the target build already
  isAppHalfCurrent: boolean;
}

export type HalfResult =
  | { kind: "not_updated" }
  | { kind: "already_current" }
  | { kind: "copied"; synced: boolean; connectedAgain: boolean }
  // A part of the firmware was copied, so the half needs a full copy
  | { kind: "stopped" }
  | { kind: "unconfirmed" }
  | { kind: "checked" };

export interface Run {
  plan: Plan;
  // Whether the connection to the keyboard is still open
  connected: boolean;
  // The halves that are still to do. The first one is being done
  queue: number[];
  results: Record<number, HalfResult>;
  // The halves whose firmware may not work after a copy that failed or could not be confirmed
  unsure: number[];
  // The halves that got a restart command, so they can be in their bootloader
  restarted: number[];
  backup?: { path: string; complete: boolean };
}

export type WaitReason =
  | "no_connection"
  | "no_usb"
  | "not_linked"
  | "locked"
  | "refused"
  | "no_drive";

export type DriveProblem = "two" | "foreign" | "unreadable";

export type RetryReason =
  | { kind: "permission_denied" }
  | { kind: "drive_changed" }
  | { kind: "create_failed"; text: string }
  | { kind: "rejected"; text: string }
  | { kind: "interrupted"; percent: number; text: string }
  // Seen tells whether the drive was still there, or the app could not check it
  | { kind: "end_failed"; seen: boolean }
  | { kind: "still_there"; seen: boolean };

type Phase =
  | { phase: "closed" }
  | { phase: "start"; mode: UpdateMode }
  | { phase: "ask_older"; run: Run }
  | { phase: "guard"; run: Run }
  | { phase: "backup"; run: Run; isReading: boolean }
  // The reason is missing in a rescue, which can make no backup
  | { phase: "ask_no_backup"; run: Run; reason?: string }
  | {
      phase: "enter";
      run: Run;
      // When it was first asked whom the drive belongs to
      since: number;
      // Begin with the half whose drive is there, when there is one such half
      pickFirst: boolean;
      // The drive of the half, while it is checked that it belongs to this keyboard
      driveId?: string;
    }
  // Known tells whether the keyboard reports the half as running, or could not say it
  | { phase: "foreign"; run: Run; known: boolean }
  | {
      phase: "restarting";
      run: Run;
      since: number;
      // Whether the keyboard took the command, or the request ended without an answer
      isAnswered: boolean;
      problem?: DriveProblem;
    }
  | {
      phase: "wait_drive";
      run: Run;
      reason: WaitReason;
      problem?: DriveProblem;
      // Another half that is still to do and has its drive there
      otherHalf?: number;
    }
  // It is stalled when there was no progress for a long time, but it still runs then
  | { phase: "writing"; run: Run; percent: number; isStalled: boolean }
  | {
      phase: "wait_gone";
      run: Run;
      // Undefined when the last write failed
      copied?: { synced: boolean };
      // When the last scan that answered identified the drive. Undefined when it did not
      seenAt?: number;
    }
  | { phase: "retry"; run: Run; reason: RetryReason }
  | { phase: "ask_uncertain"; run: Run }
  | { phase: "wait_back"; run: Run; since: number; sawGap: boolean }
  // Known tells whether the keyboard reports the half as not connected, or could not say it
  | { phase: "ask_back"; run: Run; known: boolean }
  | { phase: "reconnect"; run: Run }
  | { phase: "done"; run: Run }
  // The keyboard came back with another build, or it did not come back
  | {
      phase: "failed";
      run: Run;
      reason:
        | { kind: "other_version"; reported?: FirmwareIdentity }
        | { kind: "timeout" };
    };

// The ticket changes with every new phase, so a result that belongs to an earlier phase or run is told apart
export type FlowState = Phase & { ticket: number };

export interface HalfInfo {
  id: number;
  connected: boolean;
  canRestart: boolean;
  hasUsbHost: boolean;
}

export type HalfDrive = Pick<DriveScan, "status" | "driveId">;

// What an effect found out. The ticket is the one of the state that asked for the effect
export type EffectResult =
  | { type: "backupRead" }
  | { type: "backupSaved"; path: string; complete: boolean }
  | { type: "backupFailed"; reason: string }
  // The drives by half. A half without an entry has none
  | { type: "scanned"; drives: Record<number, HalfDrive | undefined> }
  // Without halves the connection is closed
  | { type: "infoRead"; halves?: HalfInfo[] }
  // The keyboard answered with an error, so it is there and nothing is known about its halves
  | { type: "infoFailed" }
  | { type: "restartAnswered"; answer: "sent" | "none" | "locked" | "refused" }
  | { type: "progress"; written: number; total: number }
  | {
      type: "written";
      result: FirmwareWriteResult | { status: "rejected"; text: string };
    }
  | { type: "reconnected"; firmware?: FirmwareIdentity }
  // The time of the phase is over, also when something else has not answered
  | { type: "expired" };

export type FlowEvent =
  | { type: "open"; mode: UpdateMode }
  | { type: "update"; plan: Plan }
  | { type: "confirm" }
  | { type: "tryAgain" }
  | { type: "otherHalfFirst" }
  | { type: "cancel" }
  // The app is closing
  | { type: "leave" }
  | { type: "connectionLost" }
  | { type: "guardPassed" }
  | { type: "guardEnded" }
  | (EffectResult & { ticket: number });

export type FlowEffect =
  | { kind: "guard" }
  | { kind: "cancelGuard" }
  | { kind: "backup" }
  | { kind: "scan"; delayMs: number }
  | { kind: "readInfo"; delayMs: number }
  | { kind: "restart"; half: number }
  | { kind: "write"; half: number; driveId: string }
  // Close the connection on purpose
  | { kind: "disconnect" }
  // Try until the phase ends
  | { kind: "reconnect" }
  // Tell when this time is over. A later one in the same phase replaces it
  | { kind: "expire"; delayMs: number }
  | { kind: "tellLost" }
  | { kind: "tellStopped"; run: Run }
  | { kind: "tellInBootloader"; run: Run; half: number };

export interface FlowContext {
  // In milliseconds
  now: number;
}

export type FlowStep = [FlowState, FlowEffect[]];

export const CLOSED: FlowState = { phase: "closed", ticket: 0 };

export const currentHalf = (run: Run): number => run.queue[0];

// Refuse edits from the end of the guard until the dialog closes
export const holdsEdits = (state: FlowState): boolean =>
  "run" in state && state.phase !== "ask_older" && state.phase !== "guard";

export const isCopying = (state: FlowState): boolean =>
  state.phase === "writing" || state.phase === "wait_gone";

const go = (
  state: FlowState,
  next: Phase,
  effects: FlowEffect[] = []
): FlowStep => [{ ...next, ticket: state.ticket + 1 }, effects];

const isStarted = ({ kind }: HalfResult) =>
  kind !== "not_updated" && kind !== "already_current";

// Tell whether a half got a copy in this run
export const hasCopies = (run: Run): boolean =>
  Object.values(run.results).some(isStarted);

const withResult = (run: Run, result: HalfResult): Run => ({
  ...run,
  results: { ...run.results, [currentHalf(run)]: result },
});

const withoutRestart = (run: Run): Run => ({
  ...run,
  restarted: run.restarted.filter((id) => id !== currentHalf(run)),
});

const withUnsure = (run: Run): Run => ({
  ...run,
  unsure: [...new Set([...run.unsure, currentHalf(run)])],
});

// Put a half first and keep the order of the others
const withFirst = (run: Run, half: number): Run => ({
  ...run,
  queue: [half, ...run.queue.filter((id) => id !== half)],
});

const isAppHalf = (run: Run) => currentHalf(run) === run.plan.appHalf;

function createRun(plan: Plan): Run {
  const isLeftOut = (id: number) =>
    plan.mode === "normal" && plan.isAppHalfCurrent && id === plan.appHalf;

  return {
    plan,
    connected: plan.mode === "normal",
    queue: plan.board.flashOrder.filter((id) => !isLeftOut(id)),
    results: Object.fromEntries(
      plan.board.flashOrder.map((id) => [
        id,
        { kind: isLeftOut(id) ? "already_current" : "not_updated" },
      ])
    ),
    unsure: [],
    restarted: [],
  };
}

const enter = (
  state: FlowState,
  run: Run,
  { now }: FlowContext,
  pickFirst = false
) =>
  go(state, { phase: "enter", run, since: now, pickFirst }, [
    { kind: "scan", delayMs: 0 },
  ]);

const waitForDrive = (
  state: FlowState,
  run: Run,
  reason: WaitReason,
  problem?: DriveProblem
) =>
  go(state, { phase: "wait_drive", run, reason, problem }, [
    { kind: "scan", delayMs: SCAN_INTERVAL_MS },
  ]);

const write = (state: FlowState, run: Run, driveId: string) =>
  go(state, { phase: "writing", run, percent: 0, isStalled: false }, [
    { kind: "write", half: currentHalf(run), driveId },
    { kind: "expire", delayMs: COPY_STALLED_TIMEOUT_MS },
  ]);

const startReconnect = (state: FlowState, run: Run) =>
  go(state, { phase: "reconnect", run }, [
    { kind: "reconnect" },
    { kind: "expire", delayMs: RECONNECT_TIMEOUT_MS },
  ]);

// Go on after the current half
function next(state: FlowState, run: Run, context: FlowContext): FlowStep {
  const rest = { ...run, queue: run.queue.slice(1) };

  if (rest.queue.length > 0) {
    return enter(state, rest, context);
  }

  return rest.plan.mode === "rescue" || rest.connected
    ? go(state, { phase: "done", run: rest })
    : startReconnect(state, rest);
}

const close = (state: FlowState, effects: FlowEffect[] = []) =>
  go(state, { phase: "closed" }, effects);

const tellInBootloader = (run: Run): FlowEffect[] =>
  run.restarted
    .filter((id) => !isStarted(run.results[id]))
    .map((half) => ({ kind: "tellInBootloader", run, half }));

function cancel(state: FlowState): FlowStep {
  switch (state.phase) {
    case "closed":
    case "writing":
    case "wait_gone":
      return [state, []];
    case "start":
    case "done":
    case "failed":
      return close(state);
    case "guard":
      return close(state, [{ kind: "cancelGuard" }]);
    default:
      return close(state, [
        ...(state.phase === "reconnect"
          ? [{ kind: "disconnect" } as const]
          : []),
        ...(hasCopies(state.run)
          ? [{ kind: "tellStopped", run: state.run } as const]
          : []),
        ...tellInBootloader(state.run),
      ]);
  }
}

function connectionLost(state: FlowState): FlowStep {
  switch (state.phase) {
    case "closed":
      return [state, []];
    case "start":
      return state.mode === "normal"
        ? close(state, [{ kind: "tellLost" }])
        : [state, []];
    case "ask_older":
    case "guard":
    case "backup":
    case "ask_no_backup":
      // Never go on as a rescue without the user's choice for one
      return state.run.plan.mode === "normal"
        ? close(state, [
            ...(state.phase === "guard"
              ? [{ kind: "cancelGuard" } as const]
              : []),
            { kind: "tellLost" },
          ])
        : [state, []];
    default:
      return [{ ...state, run: { ...state.run, connected: false } }, []];
  }
}

const startBackup = (state: FlowState, run: Run) =>
  go(state, { phase: "backup", run, isReading: true }, [{ kind: "backup" }]);

function confirm(state: FlowState, context: FlowContext): FlowStep {
  switch (state.phase) {
    case "ask_older":
      return go(state, { phase: "guard", run: state.run }, [{ kind: "guard" }]);
    case "ask_no_backup":
      return enter(
        state,
        state.run,
        context,
        state.run.plan.mode === "rescue"
      );
    case "ask_uncertain":
    case "ask_back":
      return next(state, state.run, context);
    default:
      return [state, []];
  }
}

function tryAgain(state: FlowState, context: FlowContext): FlowStep {
  switch (state.phase) {
    case "ask_no_backup":
      return state.run.plan.mode === "normal"
        ? startBackup(state, state.run)
        : [state, []];
    case "foreign":
    case "wait_drive":
    case "retry":
    case "ask_uncertain":
      return enter(state, state.run, context);
    case "failed":
      return state.reason.kind === "timeout"
        ? startReconnect(state, state.run)
        : [state, []];
    default:
      return [state, []];
  }
}

function update(state: FlowState, plan: Plan): FlowStep {
  if (state.phase !== "start" || state.mode !== plan.mode) {
    return [state, []];
  }

  const run = createRun(plan);
  if (run.queue.length === 0) {
    return [state, []];
  }

  if (plan.mode === "rescue") {
    return go(state, { phase: "ask_no_backup", run });
  }

  return plan.isOlder
    ? go(state, { phase: "ask_older", run })
    : go(state, { phase: "guard", run }, [{ kind: "guard" }]);
}

type Drives = Record<number, HalfDrive | undefined>;

const isThere = (drive: HalfDrive | undefined) => drive?.status === "one";

const problemOf = (drive: HalfDrive | undefined): DriveProblem | undefined =>
  drive?.status === "two" ||
  drive?.status === "foreign" ||
  drive?.status === "unreadable"
    ? drive.status
    : undefined;

// Take the drive of the half. With a connection, read first which halves are running
function scannedOnEnter(
  state: FlowState & { phase: "enter" },
  drives: Drives,
  { now }: FlowContext
): FlowStep {
  const found = state.run.queue.filter((id) => isThere(drives[id]));
  const run =
    state.pickFirst && found.length === 1
      ? withFirst(state.run, found[0])
      : state.run;
  const drive = drives[currentHalf(run)];

  switch (drive?.status) {
    case "permission_denied":
      return go(state, { phase: "retry", run, reason: { kind: drive.status } });
    case "two":
    case "foreign":
    case "unreadable":
      return waitForDrive(state, run, "no_connection", drive.status);
  }

  const driveId = drive?.driveId ?? undefined;
  if (run.connected) {
    return [
      { ...state, run, driveId, pickFirst: false, since: now },
      [{ kind: "readInfo", delayMs: 0 }],
    ];
  }

  return driveId === undefined
    ? waitForDrive(state, run, "no_connection")
    : write(state, run, driveId);
}

function infoOnEnter(
  state: FlowState & { phase: "enter" },
  halves: HalfInfo[] | undefined,
  context: FlowContext
): FlowStep {
  const { driveId } = state;
  const { now } = context;
  const run = { ...state.run, connected: !!halves };
  const half = halves?.find((h) => h.id === currentHalf(run));

  if (driveId !== undefined) {
    // The half that answers is running, whatever the list says
    const isFree = !halves || (half && !half.connected && !isAppHalf(run));

    return isFree
      ? write(state, run, driveId)
      : askOwnerAgain(state, run, !!half, context);
  }

  if (!halves) {
    return waitForDrive(state, run, "no_connection");
  }

  if (!half?.connected) {
    return waitForDrive(state, run, "not_linked");
  }

  if (!half.canRestart) {
    return waitForDrive(state, run, "refused");
  }

  // Without a data cable the bootloader returns to the firmware, and the keyboard is locked then
  if (isAppHalf(run) && !half.hasUsbHost) {
    return waitForDrive(state, run, "no_usb");
  }

  const restarted = [...withoutRestart(run).restarted, half.id];

  return go(
    state,
    {
      phase: "restarting",
      run: { ...run, restarted },
      since: now,
      isAnswered: false,
    },
    [
      { kind: "restart", half: half.id },
      { kind: "scan", delayMs: SCAN_INTERVAL_MS },
      { kind: "expire", delayMs: DRIVE_APPEARS_TIMEOUT_MS },
    ]
  );
}

// Ask again whom the drive belongs to, until the time is over
const askOwnerAgain = (
  state: FlowState & { phase: "enter" },
  run: Run,
  known: boolean,
  { now }: FlowContext
): FlowStep =>
  now - state.since >= DRIVE_OWNER_TIMEOUT_MS
    ? go(state, { phase: "foreign", run, known })
    : [{ ...state, run }, [{ kind: "readInfo", delayMs: INFO_INTERVAL_MS }]];

// An error shows that the keyboard is there, so a drive can belong to another one
const infoFailedOnEnter = (
  state: FlowState & { phase: "enter" },
  context: FlowContext
): FlowStep =>
  state.driveId === undefined
    ? waitForDrive(state, state.run, "refused")
    : askOwnerAgain(state, state.run, false, context);

function scannedOnRestart(
  state: FlowState & { phase: "restarting" },
  drives: Drives,
  context: FlowContext
): FlowStep {
  const { run } = state;
  const drive = drives[currentHalf(run)];

  switch (drive?.status) {
    case "permission_denied":
      return go(state, { phase: "retry", run, reason: { kind: drive.status } });
    case "two":
      return waitForDrive(state, run, "no_drive", drive.status);
  }

  // A scan can take longer than the time for the drive, and its timer can come after it
  if (context.now - state.since >= DRIVE_APPEARS_TIMEOUT_MS) {
    return isThere(drive)
      ? enter(state, run, context)
      : waitForDrive(state, run, "no_drive", problemOf(drive));
  }

  // Take the drive without a check only when the app has just restarted this half
  if (state.isAnswered && isThere(drive) && drive?.driveId) {
    return write(state, run, drive.driveId);
  }

  return [
    { ...state, problem: problemOf(drive) },
    [{ kind: "scan", delayMs: SCAN_INTERVAL_MS }],
  ];
}

function restartAnswered(
  state: FlowState & { phase: "restarting" },
  answer: "sent" | "none" | "locked" | "refused"
): FlowStep {
  const { run } = state;

  if (answer === "locked" || answer === "refused") {
    return waitForDrive(state, withoutRestart(run), answer);
  }

  // Wait for the drive. A lost answer is no failure, since the half can have restarted before it was sent
  return run.connected && isAppHalf(run)
    ? [
        { ...state, isAnswered: true, run: { ...run, connected: false } },
        [{ kind: "disconnect" }],
      ]
    : [{ ...state, isAnswered: true }, []];
}

function scannedOnWaitDrive(
  state: FlowState & { phase: "wait_drive" },
  drives: Drives,
  context: FlowContext
): FlowStep {
  const { run } = state;
  const drive = drives[currentHalf(run)];

  switch (drive?.status) {
    case "one":
      return enter(state, run, context);
    case "permission_denied":
      return go(state, { phase: "retry", run, reason: { kind: drive.status } });
  }

  return [
    {
      ...state,
      problem: problemOf(drive),
      otherHalf: run.queue.slice(1).find((id) => isThere(drives[id])),
    },
    [{ kind: "scan", delayMs: SCAN_INTERVAL_MS }],
  ];
}

const percentOf = (written: number, total: number) =>
  total > 0 ? Math.floor((written / total) * 100) : 0;

function written(
  state: FlowState & { phase: "writing" },
  result: FirmwareWriteResult | { status: "rejected"; text: string }
): FlowStep {
  const { run } = state;
  // The app cannot be left here, so end this also when no scan answers
  const waitGone = (copied?: { synced: boolean }) =>
    go(state, { phase: "wait_gone", run, copied }, [
      { kind: "scan", delayMs: SCAN_INTERVAL_MS },
      {
        kind: "expire",
        delayMs: copied
          ? DRIVE_GONE_TIMEOUT_MS
          : DRIVE_GONE_AFTER_FAILURE_TIMEOUT_MS,
      },
    ]);
  const retry = (reason: RetryReason, after = run) =>
    go(state, { phase: "retry", run: after, reason });

  switch (result.status) {
    case "complete":
      return waitGone({ synced: result.synced });
    case "last_write_failed":
      return waitGone();
    case "interrupted":
      return retry(
        {
          kind: "interrupted",
          percent: percentOf(result.written, result.total),
          text: result.text,
        },
        withUnsure(withResult(run, { kind: "stopped" }))
      );
    case "create_failed":
    case "rejected":
      return retry({ kind: result.status, text: result.text });
    case "permission_denied":
    case "drive_changed":
      return retry({ kind: result.status });
  }
}

// Give up on a copy whose end is not known
const retryUnconfirmed = (
  state: FlowState & { run: Run },
  reason: RetryReason
) =>
  go(state, {
    phase: "retry",
    run: withUnsure(withResult(state.run, { kind: "unconfirmed" })),
    reason,
  });

function scannedOnWaitGone(
  state: FlowState & { phase: "wait_gone" },
  drives: Drives,
  context: FlowContext
): FlowStep {
  const { copied, run } = state;
  const status = drives[currentHalf(run)]?.status ?? "none";

  if (status === "permission_denied") {
    return retryUnconfirmed(state, { kind: status });
  }

  if (status !== "none") {
    return [
      // Do not count a drive that is unclear, since it need not be the one of the half
      { ...state, seenAt: status === "one" ? context.now : undefined },
      [{ kind: "scan", delayMs: SCAN_INTERVAL_MS }],
    ];
  }

  if (!copied) {
    const unconfirmed = withUnsure(withResult(run, { kind: "unconfirmed" }));

    // The version settles it for the half that reports one, but a rescue does not connect
    return isAppHalf(run) && run.plan.mode === "normal"
      ? next(state, unconfirmed, context)
      : go(state, { phase: "ask_uncertain", run: unconfirmed });
  }

  const done = withResult(run, {
    kind: "copied",
    synced: copied.synced,
    connectedAgain: false,
  });

  return run.connected && !isAppHalf(run)
    ? go(
        state,
        { phase: "wait_back", run: done, since: context.now, sawGap: false },
        [{ kind: "readInfo", delayMs: 0 }]
      )
    : next(state, done, context);
}

const expiredOnWaitGone = (
  state: FlowState & { phase: "wait_gone" },
  { now }: FlowContext
): FlowStep =>
  retryUnconfirmed(state, {
    kind: state.copied ? "still_there" : "end_failed",
    seen: state.seenAt !== undefined && now - state.seenAt <= DRIVE_SEEN_MS,
  });

function infoOnWaitBack(
  state: FlowState & { phase: "wait_back" },
  halves: HalfInfo[] | undefined,
  context: FlowContext
): FlowStep {
  const run = { ...state.run, connected: !!halves };

  if (!halves) {
    return go(state, { phase: "ask_back", run, known: false });
  }

  // A half that is missing in the list is neither connected nor a gap
  const isConnected = halves.find((h) => h.id === currentHalf(run))?.connected;

  if (isConnected && state.sawGap) {
    const result = run.results[currentHalf(run)];

    return next(
      state,
      result.kind === "copied"
        ? withResult(run, { ...result, connectedAgain: true })
        : run,
      context
    );
  }

  if (isConnected && context.now - state.since >= CONNECTED_WITHOUT_GAP_MS) {
    return next(state, run, context);
  }

  return isConnected
    ? [state, [{ kind: "readInfo", delayMs: INFO_INTERVAL_MS }]]
    : waitOnForHalf(
        { ...state, sawGap: state.sawGap || isConnected === false },
        isConnected === false,
        context
      );
}

function waitOnForHalf(
  state: FlowState & { phase: "wait_back" },
  known: boolean,
  { now }: FlowContext
): FlowStep {
  return now - state.since >= HALF_BACK_TIMEOUT_MS
    ? go(state, { phase: "ask_back", run: state.run, known })
    : [state, [{ kind: "readInfo", delayMs: INFO_INTERVAL_MS }]];
}

function reconnected(
  state: FlowState & { phase: "reconnect" },
  firmware: FirmwareIdentity | undefined
): FlowStep {
  const { plan, results } = state.run;
  const setAppHalf = (kind: "checked" | "not_updated"): Run => ({
    ...state.run,
    connected: true,
    results: { ...results, [plan.appHalf]: { kind } },
  });

  if (firmware?.buildId !== plan.target.buildId) {
    return go(state, {
      phase: "failed",
      run: setAppHalf("not_updated"),
      reason: { kind: "other_version", reported: firmware },
    });
  }

  return go(state, {
    phase: "done",
    run:
      results[plan.appHalf]?.kind === "already_current"
        ? { ...state.run, connected: true }
        : setAppHalf("checked"),
  });
}

function backupEnded(
  state: FlowState & { phase: "backup" },
  event: { path: string; complete: boolean } | { reason: string },
  context: FlowContext
): FlowStep {
  if ("reason" in event) {
    return go(state, {
      phase: "ask_no_backup",
      run: state.run,
      reason: event.reason,
    });
  }

  const { path, complete } = event;
  const run = { ...state.run, backup: { path, complete } };

  return complete
    ? enter(state, run, context)
    : go(state, {
        phase: "ask_no_backup",
        run,
        reason: `The keyboard could not read some of its saved settings, so the backup is incomplete. It was saved to ${path}.`,
      });
}

// Handle what an effect of the present phase found out
function resultOf(
  state: FlowState,
  event: EffectResult,
  context: FlowContext
): FlowStep {
  switch (state.phase) {
    case "backup":
      switch (event.type) {
        case "backupRead":
          return [{ ...state, isReading: false }, []];
        case "backupSaved":
        case "backupFailed":
          return backupEnded(state, event, context);
      }
      break;

    case "enter":
      switch (event.type) {
        case "scanned":
          return scannedOnEnter(state, event.drives, context);
        case "infoRead":
          return infoOnEnter(state, event.halves, context);
        case "infoFailed":
          return infoFailedOnEnter(state, context);
      }
      break;

    case "restarting":
      switch (event.type) {
        case "scanned":
          return scannedOnRestart(state, event.drives, context);
        case "restartAnswered":
          return restartAnswered(state, event.answer);
        case "expired":
          return waitForDrive(state, state.run, "no_drive", state.problem);
      }
      break;

    case "wait_drive":
      if (event.type === "scanned") {
        return scannedOnWaitDrive(state, event.drives, context);
      }
      break;

    case "writing":
      switch (event.type) {
        case "progress":
          return [
            {
              ...state,
              percent: percentOf(event.written, event.total),
              isStalled: false,
            },
            [{ kind: "expire", delayMs: COPY_STALLED_TIMEOUT_MS }],
          ];
        case "written":
          return written(state, event.result);
        case "expired":
          // Only the answer to the write ends the copy, since it can still go on
          return [{ ...state, isStalled: true }, []];
      }
      break;

    case "wait_gone":
      switch (event.type) {
        case "scanned":
          return scannedOnWaitGone(state, event.drives, context);
        case "expired":
          return expiredOnWaitGone(state, context);
      }
      break;

    case "wait_back":
      switch (event.type) {
        case "infoRead":
          return infoOnWaitBack(state, event.halves, context);
        case "infoFailed":
          return waitOnForHalf(state, false, context);
      }
      break;

    case "reconnect":
      switch (event.type) {
        case "reconnected":
          return reconnected(state, event.firmware);
        case "expired":
          // End the attempt that is still running
          return go(
            state,
            { phase: "failed", run: state.run, reason: { kind: "timeout" } },
            [{ kind: "disconnect" }]
          );
      }
      break;
  }

  return [state, []];
}

export function step(
  state: FlowState,
  event: FlowEvent,
  context: FlowContext
): FlowStep {
  switch (event.type) {
    case "open":
      return state.phase === "closed"
        ? go(state, { phase: "start", mode: event.mode })
        : [state, []];
    case "update":
      return update(state, event.plan);
    case "confirm":
      return confirm(state, context);
    case "tryAgain":
      return tryAgain(state, context);
    case "otherHalfFirst":
      return state.phase === "wait_drive" && state.otherHalf !== undefined
        ? enter(state, withFirst(state.run, state.otherHalf), context)
        : [state, []];
    case "cancel":
      return cancel(state);
    case "leave":
      return state.phase === "closed" ? [state, []] : close(state);
    case "connectionLost":
      return connectionLost(state);
    case "guardPassed":
      return state.phase === "guard"
        ? startBackup(state, state.run)
        : [state, []];
    case "guardEnded":
      return state.phase === "guard" ? close(state) : [state, []];
    default:
      return event.ticket === state.ticket
        ? resultOf(state, event, context)
        : [state, []];
  }
}
