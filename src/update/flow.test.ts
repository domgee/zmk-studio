import { describe, expect, it } from "vitest";
import { TARGET, testBoard, testPlan } from "../test/testBoard";
import type { DriveScan, FirmwareWriteResult } from "./firmwareTypes";
import {
  CLOSED,
  type EffectResult,
  type FlowEffect,
  type FlowEvent,
  type FlowState,
  type HalfInfo,
  isCopying,
  type Plan,
  type Run,
  step,
} from "./flow";
import {
  flowLines,
  flowNotes,
  inBootloaderText,
  resultLines,
  stoppedText,
} from "./texts";

const MAIN = 0;
const SIDE = 1;

const COMPLETE: FirmwareWriteResult = { status: "complete", synced: true };

// Give the states of the halves, with the app on USB unless told otherwise
const halves = ({
  side = true,
  hasUsbHost = true,
  canRestart = true,
} = {}): HalfInfo[] => [
  { id: MAIN, connected: true, canRestart, hasUsbHost },
  { id: SIDE, connected: side, canRestart, hasUsbHost: false },
];

type Status = DriveScan["status"];

class Flow {
  state: FlowState = CLOSED;
  now = 1000;
  // Everything the flow has asked for
  effects: FlowEffect[] = [];
  // What the last event asked for
  last: FlowEffect[] = [];

  send(event: FlowEvent) {
    [this.state, this.last] = step(this.state, event, { now: this.now });
    this.effects.push(...this.last);
    return this;
  }

  // Send what an effect of the present state found out
  tell(result: EffectResult) {
    return this.send({ ...result, ticket: this.state.ticket });
  }

  later(ms: number) {
    this.now += ms;
    return this;
  }

  scan(drives: Record<number, Status> = {}) {
    return this.tell({
      type: "scanned",
      drives: Object.fromEntries(
        Object.entries(drives).map(([half, status]) => [
          half,
          { status, driveId: status === "one" ? `drive ${half}` : null },
        ])
      ),
    });
  }

  info(found?: HalfInfo[]) {
    return this.tell({ type: "infoRead", halves: found });
  }

  written(result: FirmwareWriteResult) {
    return this.tell({ type: "written", result });
  }

  // Start a normal update and stop where its first half is looked for
  toEnter(plan: Partial<Plan> = {}) {
    return this.send({ type: "open", mode: "normal" })
      .send({ type: "update", plan: testPlan(plan) })
      .send({ type: "guardPassed" })
      .tell({ type: "backupRead" })
      .tell({ type: "backupSaved", path: "/b/file", complete: true });
  }

  toRescue() {
    return this.send({ type: "open", mode: "rescue" })
      .send({ type: "update", plan: testPlan({ mode: "rescue" }) })
      .send({ type: "confirm" });
  }

  // Have the current half in its bootloader with the copy running
  toWriting(half = SIDE) {
    return this.toRestarted().scan({ [half]: "one" });
  }

  // Have the keyboard take the restart command of the current half
  toRestarted() {
    return this.scan()
      .info(halves())
      .tell({ type: "restartAnswered", answer: "sent" });
  }

  // Copy the side half and see it come back
  sideDone() {
    return this.toWriting()
      .written(COMPLETE)
      .scan()
      .info(halves({ side: false }))
      .info(halves());
  }

  get run(): Run {
    if (!("run" in this.state)) {
      throw new Error(`No run in ${this.state.phase}`);
    }

    return this.state.run;
  }

  get text() {
    return "run" in this.state ? flowLines(this.state).join(" ") : "";
  }

  get half() {
    return this.run.queue[0];
  }

  writes() {
    return this.effects.flatMap((e) =>
      e.kind === "write" ? [[e.half, e.driveId]] : []
    );
  }

  kinds() {
    return this.last.map((e) => e.kind);
  }
}

const flow = () => new Flow();

describe("the start of an update", () => {
  const start = (plan: Partial<Plan> = {}) =>
    flow()
      .send({ type: "open", mode: "normal" })
      .send({ type: "update", plan: testPlan(plan) });

  it("asks the guard first", () => {
    const f = start();

    expect(f.state.phase).toBe("guard");
    expect(f.kinds()).toEqual(["guard"]);
  });

  it("asks before it installs older firmware", () => {
    const f = start({ isOlder: true });
    expect(f.state.phase).toBe("ask_older");
    expect(f.text).toBe(
      "This firmware is older than the keyboard's. Settings saved by the newer firmware may not load."
    );
    expect(f.effects).toEqual([]);

    f.send({ type: "confirm" });
    expect(f.state.phase).toBe("guard");
  });

  it("closes when the guard is cancelled", () => {
    const f = start().send({ type: "guardEnded" });

    expect(f.state.phase).toBe("closed");
    expect(f.effects).toEqual([{ kind: "guard" }]);
  });

  it("makes a backup after the guard, and shows where it is until the end", () => {
    const f = start().send({ type: "guardPassed" });
    expect(f.state).toMatchObject({ phase: "backup", isReading: true });
    expect(f.kinds()).toEqual(["backup"]);
    expect(f.text).toBe("Making a backup…");

    f.tell({ type: "backupRead" });
    expect(f.state).toMatchObject({ phase: "backup", isReading: false });

    f.tell({ type: "backupSaved", path: "/b/file", complete: true });
    expect(f.state.phase).toBe("enter");
    f.sideDone();
    expect(flowNotes(f.state as never)).toEqual([
      "Backup saved to /b/file.",
      "The side half is connected again.",
    ]);
  });

  it("asks when no backup can be made, and tries again", () => {
    const f = start()
      .send({ type: "guardPassed" })
      .tell({ type: "backupFailed", reason: "It is full." });
    expect(f.text).toBe(
      "No backup could be made: It is full. Update without a backup?"
    );

    f.send({ type: "tryAgain" });
    expect(f.state.phase).toBe("backup");
    expect(f.kinds()).toEqual(["backup"]);

    f.tell({ type: "backupFailed", reason: "It is full." }).send({
      type: "confirm",
    });
    expect(f.state.phase).toBe("enter");
  });

  it("asks after an incomplete backup, and says where it is", () => {
    const f = start()
      .send({ type: "guardPassed" })
      .tell({ type: "backupSaved", path: "/b/file", complete: false });

    expect(f.state.phase).toBe("ask_no_backup");
    expect(f.text).toMatch(/is incomplete\. It was saved to \/b\/file\./);

    f.send({ type: "confirm" });
    expect(flowNotes(f.state as never)).toEqual([
      "Incomplete backup saved to /b/file.",
    ]);
  });

  it.each<[string, (f: Flow) => Flow, string[]]>([
    ["start", (f) => f, ["tellLost"]],
    [
      "ask_older",
      (f) => f.send({ type: "update", plan: testPlan({ isOlder: true }) }),
      ["tellLost"],
    ],
    [
      "guard",
      (f) => f.send({ type: "update", plan: testPlan() }),
      ["cancelGuard", "tellLost"],
    ],
    [
      "backup",
      (f) =>
        f
          .send({ type: "update", plan: testPlan() })
          .send({ type: "guardPassed" }),
      ["tellLost"],
    ],
    [
      "ask_no_backup",
      (f) =>
        f
          .send({ type: "update", plan: testPlan() })
          .send({ type: "guardPassed" })
          .tell({ type: "backupFailed", reason: "No." }),
      ["tellLost"],
    ],
  ])("ends when the connection is lost in %s", (phase, go, effects) => {
    const f = go(flow().send({ type: "open", mode: "normal" }));
    expect(f.state.phase).toBe(phase);

    f.send({ type: "connectionLost" });

    expect(f.state.phase).toBe("closed");
    expect(f.kinds()).toEqual(effects);
  });

  it("does nothing without the Update button", () => {
    for (const mode of ["normal", "rescue"] as const) {
      const f = flow().send({ type: "open", mode });

      f.send({ type: "confirm" })
        .send({ type: "tryAgain" })
        .send({ type: "guardPassed" })
        .send({ type: "otherHalfFirst" })
        .scan({ [MAIN]: "one", [SIDE]: "one" });

      expect(f.state).toMatchObject({ phase: "start", mode });
      expect(f.effects).toEqual([]);
    }
  });
});

describe("looking for the half", () => {
  it("restarts it and writes to the drive that shows up", () => {
    const f = flow().toEnter();
    expect(f.half).toBe(SIDE);
    expect(f.kinds()).toEqual(["scan"]);

    f.scan().info(halves());
    expect(f.state.phase).toBe("restarting");
    expect(f.last[0]).toEqual({ kind: "restart", half: SIDE });
    expect(f.text).toBe(
      "Restarting the side half… If it has no USB cable to this Mac, move the cable to it now."
    );

    f.tell({ type: "restartAnswered", answer: "sent" }).scan();
    expect(f.state.phase).toBe("restarting");
    f.scan({ [SIDE]: "one" });
    expect(f.writes()).toEqual([[SIDE, "drive 1"]]);
    expect(f.text).toBe(
      "Copying the firmware to the side half… 0 %. Do not unplug the cable."
    );
  });

  it.each(["sent", "none"] as const)(
    "closes the connection of the app's half when the restart answer is %s",
    (answer) => {
      const f = flow().toEnter().sideDone().scan().info(halves());
      expect(f.last[0]).toEqual({ kind: "restart", half: MAIN });
      expect(f.text).toBe("Restarting the main half…");

      f.tell({ type: "restartAnswered", answer });

      expect(f.state.phase).toBe("restarting");
      expect(f.kinds()).toEqual(["disconnect"]);
      expect(f.run.connected).toBe(false);
    }
  );

  it("keeps the connection when another half restarts", () => {
    const f = flow()
      .toEnter()
      .scan()
      .info(halves())
      .tell({ type: "restartAnswered", answer: "sent" });

    expect(f.last).toEqual([]);
    expect(f.run.connected).toBe(true);
  });

  it("takes no drive before the keyboard has answered the restart", () => {
    const f = flow().toEnter().scan().info(halves());

    f.scan({ [SIDE]: "one" });
    expect(f.state.phase).toBe("restarting");
    expect(f.writes()).toEqual([]);

    f.tell({ type: "restartAnswered", answer: "none" }).scan({ [SIDE]: "one" });
    expect(f.writes()).toEqual([[SIDE, "drive 1"]]);
  });

  it.each(["locked", "refused"] as const)(
    "asks whom a drive belongs to that shows up before the restart is %s",
    (answer) => {
      const f = flow()
        .toEnter()
        .scan()
        .info(halves())
        .scan({ [SIDE]: "one" });

      f.tell({ type: "restartAnswered", answer }).scan({ [SIDE]: "one" });
      expect(f.state.phase).toBe("enter");
      f.scan({ [SIDE]: "one" }).info(halves());
      f.later(10_000).info(halves());

      expect(f.state.phase).toBe("foreign");
      expect(f.writes()).toEqual([]);
    }
  );

  it("asks whom a drive belongs to when its scan took longer than 15 s", () => {
    const f = flow().toEnter().toRestarted();

    f.later(20_000).scan({ [SIDE]: "one" });

    expect(f.state.phase).toBe("enter");
    expect(f.writes()).toEqual([]);
  });

  it("stops at once for two drives of the half that restarts", () => {
    const f = flow()
      .toEnter()
      .toRestarted()
      .scan({ [SIDE]: "two" });

    expect(f.state).toMatchObject({ phase: "wait_drive", problem: "two" });
  });

  it.each(["foreign", "unreadable"] as const)(
    "waits for a drive that is %s, and tells about it after 15 s",
    (status) => {
      const f = flow()
        .toEnter()
        .toRestarted()
        .scan({ [SIDE]: status });
      expect(f.state.phase).toBe("restarting");

      f.tell({ type: "expired" });

      expect(f.state).toMatchObject({
        phase: "wait_drive",
        reason: "no_drive",
        problem: status,
      });
    }
  );

  it.each([
    [
      "locked" as const,
      "The keyboard is locked. Press its Studio unlock key and choose Try again. Or: Press C. If that does nothing: Hold D and switch the side half on.",
    ],
    [
      "refused" as const,
      "The app could not restart the side half. Connect it with a USB cable. Press C. If that does nothing: Hold D and switch the side half on.",
    ],
  ])("keeps the connection after a restart that is %s", (answer, text) => {
    const f = flow()
      .toEnter()
      .scan()
      .info(halves())
      .tell({ type: "restartAnswered", answer });

    expect(f.state.phase).toBe("wait_drive");
    expect(f.text).toBe(text);
    expect(f.run.connected).toBe(true);
    expect(f.effects.some((e) => e.kind === "disconnect")).toBe(false);

    f.send({ type: "tryAgain" }).scan().info(halves());
    expect(f.state.phase).toBe("restarting");
  });

  it("does not send a restart the keyboard cannot do", () => {
    const f = flow().toEnter().scan().info(halves({ canRestart: false }));

    expect(f.state).toMatchObject({ phase: "wait_drive", reason: "refused" });
  });

  it("asks for the cable when no drive shows up in 15 s", () => {
    const f = flow().toEnter().scan().info(halves());
    expect(f.last).toContainEqual({ kind: "expire", delayMs: 15_000 });
    f.later(14_000).scan();
    expect(f.state.phase).toBe("restarting");

    // No scan has to answer for this
    f.tell({ type: "expired" });

    expect(f.state.phase).toBe("wait_drive");
    expect(f.text).toBe(
      "The side half did not show up as a drive. It needs a USB data cable to this Mac. Plug the cable into the side half. Press C. If that does nothing: Hold D and switch the side half on."
    );
  });

  it("does not restart the app's half without a USB host", () => {
    const f = flow()
      .toEnter()
      .sideDone()
      .scan()
      .info(halves({ hasUsbHost: false }));

    expect(f.state.phase).toBe("wait_drive");
    expect(f.text).toBe(
      "Connect the main half to this Mac with a USB cable and choose Try again. Or: Press A. If that does nothing: Hold B and switch the main half on."
    );

    f.send({ type: "tryAgain" }).scan().info(halves());
    expect(f.last[0]).toEqual({ kind: "restart", half: MAIN });
  });

  it("tells when the half is not connected to the other one", () => {
    const f = flow().toEnter().scan().info(halves({ side: false }));

    expect(f.text).toBe(
      "The side half is not connected to the other half, so the app cannot restart it. Connect it to this Mac with a USB cable. Hold D and switch the side half on."
    );
  });

  it("counts a missing answer as no connection", () => {
    const f = flow().toEnter().scan().info(undefined);

    expect(f.run.connected).toBe(false);
    expect(f.text).toBe(
      "Connect the side half to this Mac with a USB cable. Press C. If that does nothing: Hold D and switch the side half on."
    );
  });

  it("treats an error of the keyboard like a refused restart", () => {
    const f = flow().toEnter().scan().tell({ type: "infoFailed" });

    expect(f.state).toMatchObject({ phase: "wait_drive", reason: "refused" });
    expect(f.run.connected).toBe(true);
  });

  it("does not stop when the connection is lost", () => {
    const f = flow().toEnter().scan().info(halves());
    f.send({ type: "connectionLost" });
    expect(f.state.phase).toBe("restarting");

    f.later(15_000).scan().scan({ [SIDE]: "one" });
    expect(f.state.phase).toBe("enter");
    f.scan({ [SIDE]: "one" });
    expect(f.writes()).toEqual([[SIDE, "drive 1"]]);
  });

  it("names another half that is in its bootloader, and can do it first", () => {
    const f = flow().toEnter().scan().info(undefined).scan({ [MAIN]: "one" });
    expect(f.text).toBe(
      "The main half is in its bootloader, not the side half."
    );
    expect(f.writes()).toEqual([]);

    f.send({ type: "otherHalfFirst" }).scan({ [MAIN]: "one" });
    expect(f.writes()).toEqual([[MAIN, "drive 0"]]);

    f.written(COMPLETE).scan().scan();
    expect(f.half).toBe(SIDE);
    expect(f.text).toBe(
      "Now the side half. Move the cable to it. Press C. If that does nothing: Hold D and switch the side half on."
    );
  });

  it.each<[Status, string]>([
    [
      "two",
      "Two drives named SIDEBOOT are connected. Unplug the keyboard that is not being updated.",
    ],
    [
      "foreign",
      "The drive SIDEBOOT does not belong to a Test Board side half. Nothing was copied.",
    ],
    [
      "unreadable",
      "The drive SIDEBOOT cannot be read. Unplug the half and start its bootloader again. Hold D and switch the side half on.",
    ],
  ])("writes to no drive that is %s", (status, text) => {
    const f = flow().toEnter().scan({ [SIDE]: status });
    expect(f.state.phase).toBe("wait_drive");
    expect(f.text).toBe(text);

    f.scan({ [SIDE]: status });
    expect(f.text).toBe(text);

    f.scan();
    expect(f.text).toMatch(/^Connect the side half to this Mac/);
    expect(f.writes()).toEqual([]);
  });

  it.each<[string, (f: Flow) => Flow]>([
    ["enter", (f) => f],
    ["restarting", (f) => f.scan().info(halves())],
    ["wait_drive", (f) => f.scan().info(undefined)],
    ["wait_gone", (f) => f.toWriting().written(COMPLETE)],
  ])("tells about blocked access in %s", (phase, go) => {
    const f = go(flow().toEnter());
    expect(f.state.phase).toBe(phase);

    f.scan({ [SIDE]: "permission_denied" });

    expect(f.state.phase).toBe("retry");
    expect(f.text).toBe(
      "macOS blocked access to the drive. Allow ZMK Studio under System Settings, Privacy & Security, Files and Folders (Removable Volumes), then choose Try again."
    );
    f.send({ type: "tryAgain" });
    expect(f.state.phase).toBe("enter");
  });
});

describe("a drive that is there while the half is listed as running", () => {
  const FOREIGN_TEXT =
    "A side half is in its bootloader, but this keyboard reports its side half as running. Unplug the other keyboard. If the drive is this keyboard's, unplug the cable between the halves. Then choose Try again.";

  // Read the info every 2 s until the flow gives up
  const waitForForeign = (f: Flow) => {
    for (let i = 0; i < 5; i++) {
      f.info(halves());
      expect(f.last).toEqual([{ kind: "readInfo", delayMs: 2000 }]);
      expect(f.text).toBe("Checking the drive…");
      f.later(2000);
    }

    return f.info(halves());
  };

  it.each<[string, (f: Flow) => Flow]>([
    ["at the start", (f) => f],
    [
      "while it waits for the drive",
      (f) => f.scan().info(halves({ side: false })).scan({ [SIDE]: "one" }),
    ],
    [
      "after Try again",
      (f) =>
        f
          .toWriting()
          .written({ status: "create_failed", text: "Busy" })
          .send({ type: "tryAgain" }),
    ],
  ])("is not written %s", (_name, go) => {
    const f = go(flow().toEnter());
    const before = f.writes().length;

    waitForForeign(f.scan({ [SIDE]: "one" }));

    expect(f.state.phase).toBe("foreign");
    expect(f.text).toBe(FOREIGN_TEXT);
    expect(f.writes()).toHaveLength(before);

    f.send({ type: "tryAgain" });
    expect(f.state.phase).toBe("enter");
  });

  it("is written once the half is listed as not connected", () => {
    const f = flow().toEnter().scan({ [SIDE]: "one" });

    f.info(halves()).later(2000).info(halves({ side: false }));

    expect(f.writes()).toEqual([[SIDE, "drive 1"]]);
  });

  it("is not written when the keyboard answers with an error", () => {
    const f = flow()
      .toEnter()
      .scan({ [SIDE]: "one" });

    for (let i = 0; i < 5; i++) {
      f.tell({ type: "infoFailed" });
      expect(f.last).toEqual([{ kind: "readInfo", delayMs: 2000 }]);
      f.later(2000);
    }
    f.tell({ type: "infoFailed" });

    expect(f.state.phase).toBe("foreign");
    expect(f.text).toBe(
      "A side half is in its bootloader. The app could not ask the keyboard whether its side half is running. Unplug the other keyboard. If the drive is this keyboard's, unplug the cable between the halves. Then choose Try again."
    );
    expect(f.run.connected).toBe(true);
    expect(f.writes()).toEqual([]);
  });

  it("gets its 10 s also after a slow scan", () => {
    const f = flow()
      .toEnter()
      .later(30_000)
      .scan({ [SIDE]: "one" });

    f.info(halves());

    expect(f.state.phase).toBe("enter");
    f.later(2000).info(halves({ side: false }));
    expect(f.writes()).toEqual([[SIDE, "drive 1"]]);
  });

  it("is written once there is no connection", () => {
    const f = flow().toEnter().scan({ [SIDE]: "one" });

    f.info(halves()).later(2000).info(undefined);

    expect(f.writes()).toEqual([[SIDE, "drive 1"]]);
  });

  it("is never written for the half that answers the app", () => {
    const f = flow().toEnter({ isAppHalfCurrent: false }).sideDone();
    const listed = halves().map((h) => ({ ...h, connected: false }));

    f.scan({ [MAIN]: "one" }).info(listed).later(10_000).info(listed);

    expect(f.state.phase).toBe("foreign");
    expect(f.writes()).toEqual([[SIDE, "drive 1"]]);
  });
});

describe("the copy", () => {
  it("shows the progress", () => {
    const f = flow().toEnter().toWriting();

    f.tell({ type: "progress", written: 2, total: 3 });

    expect(f.text).toBe(
      "Copying the firmware to the side half… 66 %. Do not unplug the cable."
    );
  });

  it("cannot be cancelled until the drive is gone", () => {
    const f = flow().toEnter().toWriting().send({ type: "cancel" });
    expect(f.state.phase).toBe("writing");

    f.written(COMPLETE).send({ type: "cancel" });
    expect(f.state.phase).toBe("wait_gone");
    expect(f.text).toBe("Finishing…");
  });

  it.each<[string, EffectResult & { type: "written" }, string]>([
    [
      "a drive that changed",
      { type: "written", result: { status: "drive_changed" } },
      "The drive of the side half is gone or is another one. Nothing was copied. Hold D and switch the side half on. Then choose Try again.",
    ],
    [
      "a file that cannot be created",
      { type: "written", result: { status: "create_failed", text: "Full." } },
      "The firmware file could not be created on the drive: Full. Choose Try again.",
    ],
    [
      "a copy that is refused",
      { type: "written", result: { status: "rejected", text: "Busy" } },
      "The copy could not start: Busy. Choose Try again.",
    ],
    [
      "blocked access",
      { type: "written", result: { status: "permission_denied" } },
      "macOS blocked access to the drive. Allow ZMK Studio under System Settings, Privacy & Security, Files and Folders (Removable Volumes), then choose Try again.",
    ],
  ])("copied nothing with %s", (_name, result, text) => {
    const f = flow().toEnter().toWriting().tell(result);

    expect(f.state.phase).toBe("retry");
    expect(f.text).toBe(text);
    expect(f.last).toEqual([]);
    expect(resultLines(f.run)[0]).toBe("Side half: not updated.");

    // Say nothing about a stopped update, since no half was touched
    f.send({ type: "cancel" });
    expect(f.kinds()).toEqual(["tellInBootloader"]);
  });

  it("waits for Try again after it was interrupted, also with the drive still there", () => {
    const f = flow()
      .toEnter()
      .toWriting()
      .written({ status: "interrupted", written: 1, total: 3, text: "Gone" });
    expect(f.text).toBe(
      "The copy to the side half stopped at 33 %: Gone. The half needs a full copy. If its drive is still there, choose Try again. If not: Hold D and switch the side half on. Then choose Try again."
    );

    f.later(60_000).scan({ [SIDE]: "one" });
    expect(f.state.phase).toBe("retry");
    expect(f.writes()).toHaveLength(1);

    // Name only the way that works without firmware from now on
    f.send({ type: "tryAgain" }).scan().info(undefined);
    expect(f.text).toBe(
      "Connect the side half to this Mac with a USB cable. Hold D and switch the side half on."
    );
  });

  it("asks to copy again when the drive stays", () => {
    const f = flow().toEnter().toWriting().written(COMPLETE);
    expect(f.last).toContainEqual({ kind: "expire", delayMs: 10_000 });
    f.scan({ [SIDE]: "one" });
    expect(f.state.phase).toBe("wait_gone");

    f.later(1000).tell({ type: "expired" });

    expect(f.text).toBe(
      "The side half did not restart after the copy. Choose Try again to copy once more."
    );
    expect(resultLines(f.run)[0]).toMatch(/could not be confirmed/);
  });

  it.each<[string, (f: Flow) => Flow]>([
    ["no scan", (f) => f],
    ["no scan after the first one", (f) => f.scan({ [SIDE]: "one" })],
  ])("says that the end was not checked when %s answered", (_name, scan) => {
    const f = scan(flow().toEnter().toWriting().written(COMPLETE));
    f.later(10_000).tell({ type: "expired" });
    expect(f.text).toBe(
      "The app could not check whether the side half has restarted. Choose Try again to copy once more."
    );
    expect(resultLines(f.run)[0]).toMatch(/could not be confirmed/);

    const failed = scan(
      flow().toEnter().toWriting().written({ status: "last_write_failed" })
    );
    failed.later(5000).tell({ type: "expired" });
    expect(failed.text).toBe(
      "The copy to the side half stopped at the end. The app could not check whether the side half has restarted. The half needs a full copy. If its drive is still there, choose Try again. If not: Hold D and switch the side half on. Then choose Try again."
    );
  });

  it.each(["unreadable", "foreign", "two"] as const)(
    "says that the end was not checked when the last scan found %s",
    (status) => {
      const f = flow().toEnter().toWriting().written(COMPLETE);

      f.scan({ [SIDE]: "one" }).later(1000);
      f.scan({ [SIDE]: status }).tell({ type: "expired" });

      expect(f.text).toBe(
        "The app could not check whether the side half has restarted. Choose Try again to copy once more."
      );
    }
  );

  it("gives up on the drive earlier when the end failed", () => {
    const f = flow()
      .toEnter()
      .toWriting()
      .written({ status: "last_write_failed" });

    expect(f.last).toContainEqual({ kind: "expire", delayMs: 5000 });
    f.scan({ [SIDE]: "one" }).tell({ type: "expired" });

    expect(f.state.phase).toBe("retry");
    expect(f.text).toMatch(/stopped at the end\. The half needs a full copy/);
  });

  it("tells about a copy that does not go on for a minute, and waits for its end", () => {
    const f = flow().toEnter().toWriting();
    const expire = { kind: "expire", delayMs: 60_000 };
    expect(f.last).toContainEqual(expire);
    f.tell({ type: "progress", written: 1, total: 2 });
    expect(f.last).toEqual([expire]);

    f.tell({ type: "expired" }).send({ type: "cancel" });

    expect(f.state.phase).toBe("writing");
    expect(isCopying(f.state)).toBe(true);
    expect(f.text).toBe(
      "Copying the firmware to the side half… 50 %. The copy does not go on. If this does not change, unplug the side half. That stops the copy."
    );

    // Take the text away when it goes on
    f.tell({ type: "progress", written: 2, total: 3 });
    expect(f.last).toEqual([expire]);
    expect(f.text).toBe(
      "Copying the firmware to the side half… 66 %. Do not unplug the cable."
    );

    f.tell({ type: "expired" });
    f.written({ status: "interrupted", written: 2, total: 3, text: "Gone" });
    expect(f.text).toMatch(
      /^The copy to the side half stopped at 66 %: Gone\./
    );
  });

  it("never calls a half copied when only the end failed", () => {
    const f = flow()
      .toEnter()
      .toWriting()
      .written({ status: "last_write_failed" })
      .scan();
    expect(f.state.phase).toBe("ask_uncertain");
    expect(f.text).toBe(
      "The copy to the side half ended early, and the app cannot confirm it."
    );
    expect(resultLines(f.run)[0]).toBe(
      "Side half: the copy could not be confirmed. If the half does not work, run the update again."
    );

    const again = Object.assign(flow(), { state: f.state, now: f.now });
    again.send({ type: "tryAgain" });
    expect([again.state.phase, again.half]).toEqual(["enter", SIDE]);

    f.send({ type: "confirm" });
    expect([f.state.phase, f.half]).toEqual(["enter", MAIN]);
  });

  it("lets the version settle an end that failed on the app's half", () => {
    const f = flow()
      .toEnter()
      .sideDone()
      .toWriting(MAIN)
      .written({ status: "last_write_failed" })
      .scan();
    expect(f.state.phase).toBe("reconnect");

    f.tell({ type: "reconnected", firmware: TARGET });
    expect(resultLines(f.run)[1]).toMatch(/aaaaaaaa.*, checked\.$/);
  });
});

describe("a half that comes back", () => {
  const copied = (synced = true) =>
    flow().toEnter().toWriting().written({ status: "complete", synced }).scan();
  const side = (f: Flow) => resultLines(f.run)[0];
  const NOT_CHECKED =
    "The app could not check whether the side half has connected. Check that it is switched on.";

  it("is connected again only after a gap", () => {
    const f = copied();
    expect(f.state.phase).toBe("wait_back");
    expect(f.last).toEqual([{ kind: "readInfo", delayMs: 0 }]);

    f.info(halves({ side: false })).later(2000).info(halves());

    expect(f.half).toBe(MAIN);
    expect(side(f)).toBe("Side half: copied completely, connected again.");
  });

  it("is not called connected without a gap", () => {
    const f = copied().info(halves()).later(9000).info(halves());
    expect(f.state.phase).toBe("wait_back");

    f.later(1000).info(halves());

    expect(f.half).toBe(MAIN);
    expect(side(f)).toBe("Side half: copied completely.");
  });

  it("needs a gap when the drive did not confirm the end", () => {
    const unproven = copied(false).later(10_000).info(halves());
    expect(side(unproven)).toBe(
      "Side half: copied, but the drive did not confirm the end. If the half does not work, run the update again."
    );

    // A cable between the halves can fake the gap
    const seen = copied(false)
      .info(halves({ side: false }))
      .info(halves());
    expect(side(seen)).toBe("Side half: copied, connected again.");
  });

  it.each<[string, (f: Flow) => Flow]>([
    ["a list without it", (f) => f.info(halves().slice(0, 1))],
    ["an error", (f) => f.tell({ type: "infoFailed" })],
  ])("is not seen as gone by %s", (_name, answer) => {
    const f = answer(copied()).info(halves());
    expect(f.state).toMatchObject({ phase: "wait_back", sawGap: false });
    expect(f.run.connected).toBe(true);

    const never = answer(copied().later(30_000));
    expect(never.state.phase).toBe("ask_back");
    expect(never.text).toBe(NOT_CHECKED);
  });

  it.each<[string, (f: Flow) => Flow, string]>([
    [
      "after 30 s",
      (f) =>
        f
          .info(halves({ side: false }))
          .later(30_000)
          .info(halves({ side: false })),
      "The side half has not connected to the main half yet. Check that it is switched on.",
    ],
    ["without a connection", (f) => f.info(undefined), NOT_CHECKED],
  ])("is asked about %s", (_name, go, text) => {
    const f = go(copied());

    expect(f.state.phase).toBe("ask_back");
    expect(f.text).toBe(text);

    f.send({ type: "confirm" });
    expect([f.state.phase, f.half]).toEqual(["enter", MAIN]);
  });
});

describe("the end", () => {
  const toReconnect = () =>
    flow().toEnter().sideDone().toWriting(MAIN).written(COMPLETE).scan();

  it("checks the version of the app's half", () => {
    const f = toReconnect();
    expect(f.last).toEqual([
      { kind: "reconnect" },
      { kind: "expire", delayMs: 60_000 },
    ]);
    expect(f.text).toBe(
      "Waiting for the keyboard… If you moved the cable, plug it into the main half again."
    );

    f.tell({ type: "reconnected", firmware: TARGET });

    expect(f.state.phase).toBe("done");
    expect(f.text).toMatch(
      /^Update done\. Side half: copied completely, connected again\. Main half: \d{4}-\d\d-\d\d \d\d:\d\d \(aaaaaaaa\.bbbbbbbb\.cccccccc\), checked\.$/
    );
  });

  it("fails when the keyboard reports another build", () => {
    const f = toReconnect().tell({
      type: "reconnected",
      firmware: { ...TARGET, buildId: "old" },
    });

    expect(f.state.phase).toBe("failed");
    expect(f.text).toMatch(
      /^The main half reports .* \(old\), not .* \(aaaaaaaa\.bbbbbbbb\.cccccccc\), so the copy did not take effect\. Run the update again\. Side half: copied completely, connected again\. Main half: not updated\.$/
    );
    f.send({ type: "tryAgain" });
    expect(f.state.phase).toBe("failed");
  });

  it("can wait again for a keyboard that did not come back", () => {
    const f = toReconnect().tell({ type: "expired" });
    expect(f.kinds()).toEqual(["disconnect"]);

    expect(f.text).toBe(
      "The keyboard has not come back. Check that the main half is switched on, then connect. The app compares the version when it connects. Side half: copied completely, connected again. Main half: copied completely."
    );

    f.send({ type: "tryAgain" });
    expect(f.kinds()).toEqual(["reconnect", "expire"]);
  });

  it("does not reconnect when the connection is still open", () => {
    const f = flow().toEnter({ isAppHalfCurrent: true }).sideDone();

    expect(f.state.phase).toBe("done");
    expect(f.text).toBe(
      "Update done. Side half: copied completely, connected again. Main half: already had this version."
    );
  });

  it("keeps the app's half as left out after a cable move", () => {
    const f = flow().toEnter({ isAppHalfCurrent: true });
    f.scan()
      .info(undefined)
      .scan({ [SIDE]: "one" })
      .scan({ [SIDE]: "one" })
      .written(COMPLETE)
      .scan();
    expect(f.state.phase).toBe("reconnect");

    f.tell({ type: "reconnected", firmware: TARGET });

    expect(resultLines(f.run)[1]).toBe("Main half: already had this version.");
  });

  it("tells how far it got after a Cancel", () => {
    const f = flow().toEnter().sideDone().send({ type: "cancel" });

    expect(f.state.phase).toBe("closed");
    const [effect] = f.last;
    expect(effect.kind === "tellStopped" && stoppedText(effect.run)).toBe(
      "Update stopped. Side half: copied completely, connected again. Main half: not updated. Run the update again."
    );
  });

  it("stops the reconnect with a Cancel", () => {
    const f = toReconnect().send({ type: "cancel" });

    expect(f.kinds()).toEqual(["disconnect", "tellStopped"]);
  });

  it.each<[string, (f: Flow) => Flow, string[]]>([
    ["the start screen", (f) => f.send({ type: "open", mode: "normal" }), []],
    [
      "the guard",
      (f) =>
        f
          .send({ type: "open", mode: "normal" })
          .send({ type: "update", plan: testPlan() }),
      ["cancelGuard"],
    ],
    ["the first half", (f) => f.toEnter(), []],
    ["the wait for a drive", (f) => f.toEnter().scan().info(undefined), []],
    [
      "a half that is asked about",
      (f) => f.toEnter().toWriting().written(COMPLETE).scan().info(undefined),
      ["tellStopped"],
    ],
  ])("closes on Cancel from %s", (_name, go, effects) => {
    const f = go(flow()).send({ type: "cancel" });

    expect(f.state.phase).toBe("closed");
    expect(f.kinds()).toEqual(effects);
  });

  it.each<[string, (f: Flow) => Flow, boolean]>([
    ["before the restart is sent", (f) => f, false],
    ["while the restart runs", (f) => f.scan().info(halves()), true],
    [
      "after the wait for the drive",
      (f) => f.toRestarted().tell({ type: "expired" }),
      true,
    ],
    [
      "after a refused restart",
      (f) =>
        f
          .scan()
          .info(halves())
          .tell({ type: "restartAnswered", answer: "refused" }),
      false,
    ],
    [
      "after a copy that could not start",
      (f) => f.toWriting().written({ status: "drive_changed" }),
      true,
    ],
    [
      "after a copy",
      (f) => f.toWriting().written(COMPLETE).scan().info(undefined),
      false,
    ],
  ])(
    "tells on Cancel when the half can be in its bootloader, %s",
    (_name, go, expected) => {
      const f = go(flow().toEnter()).send({ type: "cancel" });

      const told = f.last.flatMap((e) =>
        e.kind === "tellInBootloader" ? inBootloaderText(e.run, e.half) : []
      );
      expect(told).toEqual(
        expected
          ? [
              "The side half may still be in its bootloader. Switch it off and on again.",
            ]
          : []
      );
    }
  );

  it("ignores everything after the app is left", () => {
    const f = flow().toEnter().toRestarted();
    const { ticket } = f.state;

    f.send({ type: "leave" });
    expect(f.state.phase).toBe("closed");
    expect(f.last).toEqual([]);

    f.send({
      type: "scanned",
      drives: { [SIDE]: { status: "one", driveId: "drive 1" } },
      ticket,
    });
    expect(f.state.phase).toBe("closed");
    expect(f.writes()).toEqual([]);
  });

  it("says nothing more when a finished update is closed", () => {
    const f = toReconnect()
      .tell({ type: "reconnected", firmware: TARGET })
      .send({ type: "cancel" });

    expect(f.state.phase).toBe("closed");
    expect(f.last).toEqual([]);
  });

  it("ignores results that arrive after a Cancel or for an earlier state", () => {
    const f = flow().toEnter();
    const { ticket } = f.state;
    const drives = { [SIDE]: { status: "one" as const, driveId: "drive 1" } };

    f.send({ type: "cancel" }).send({ type: "scanned", drives, ticket });
    expect(f.state.phase).toBe("closed");

    f.toRescue().send({ type: "scanned", drives, ticket });
    expect(f.state.phase).toBe("enter");
    expect(f.writes()).toEqual([]);

    const restarting = flow().toEnter().scan().info(halves());
    const old = restarting.state.ticket;
    restarting
      .send({ type: "cancel" })
      .send({ type: "restartAnswered", answer: "locked", ticket: old });
    expect(restarting.state.phase).toBe("closed");
    expect(restarting.last).toEqual([]);
  });
});

describe("a rescue", () => {
  const opened = () => flow().send({ type: "open", mode: "rescue" });

  it("asks to go on without a backup, and looks for drives only then", () => {
    const f = opened().send({
      type: "update",
      plan: testPlan({ mode: "rescue" }),
    });
    expect(f.text).toBe(
      "There is no connection to the keyboard, so no backup can be made. Update without a backup?"
    );
    f.send({ type: "tryAgain" }).send({ type: "connectionLost" });
    expect(f.state.phase).toBe("ask_no_backup");
    expect(f.effects).toEqual([]);

    f.send({ type: "confirm" });
    expect(f.kinds()).toEqual(["scan"]);
  });

  it.each<[string, Record<number, Status>, number]>([
    ["the half that is there", { [MAIN]: "one", [SIDE]: "none" }, MAIN],
    ["the first half when both are there", { 0: "one", 1: "one" }, SIDE],
  ])("starts with %s", (_name, drives, half) => {
    const f = flow().toRescue().scan(drives);

    expect(f.writes()).toEqual([[half, `drive ${half}`]]);
  });

  it("does both halves by their bootloader keys, and does not reconnect", () => {
    const f = flow().toRescue().scan();
    expect(f.text).toBe(
      "Connect the side half to this Mac with a USB cable. Hold D and switch the side half on."
    );

    f.scan({ [SIDE]: "one" }).scan({ [SIDE]: "one" }).written(COMPLETE).scan();
    f.scan();
    expect(f.text).toBe(
      "Now the main half. Move the cable to it. Hold B and switch the main half on."
    );
    f.scan({ [MAIN]: "one" }).scan({ [MAIN]: "one" }).written(COMPLETE).scan();

    expect(f.state.phase).toBe("done");
    expect(f.text).toBe(
      "Side half: copied completely. Main half: copied completely. Connect to the keyboard to check its version."
    );
    expect(f.effects.map((e) => e.kind)).not.toContain("reconnect");
  });

  it("asks about the app's half too when its end failed", () => {
    const f = flow()
      .toRescue()
      .scan({ [MAIN]: "one" })
      .written({ status: "last_write_failed" })
      .scan();

    expect(f.state.phase).toBe("ask_uncertain");
  });
});

describe("whole runs", () => {
  it("does everything with two cables after one click", () => {
    const f = flow()
      .toEnter()
      .sideDone()
      .toWriting(MAIN)
      .written(COMPLETE)
      .scan()
      .tell({ type: "reconnected", firmware: TARGET });

    expect(f.state.phase).toBe("done");
    expect(
      f.effects.flatMap((e) =>
        ["scan", "readInfo", "expire"].includes(e.kind) ? [] : e.kind
      )
    ).toEqual([
      "guard",
      "backup",
      "restart",
      "write",
      "restart",
      "disconnect",
      "write",
      "reconnect",
    ]);
  });

  it("goes on with one cable that is moved twice", () => {
    const f = flow().toEnter().scan().info(halves());
    f.tell({ type: "expired" }).send({ type: "connectionLost" });
    f.scan({ [SIDE]: "one" }).scan({ [SIDE]: "one" });
    f.written(COMPLETE).scan().scan();
    expect(f.text).toMatch(/^Now the main half\. Move the cable to it\./);

    f.scan({ [MAIN]: "one" }).scan({ [MAIN]: "one" }).written(COMPLETE).scan();
    f.tell({ type: "reconnected", firmware: TARGET });

    expect(f.state.phase).toBe("done");
    expect(f.writes().map(([half]) => half)).toEqual([SIDE, MAIN]);
  });

  it("goes on over Bluetooth when the connection outlives the cable move", () => {
    const f = flow()
      .toEnter()
      .sideDone()
      .scan()
      .info(halves({ hasUsbHost: false }))
      .send({ type: "tryAgain" })
      .toWriting(MAIN);

    expect(f.writes().map(([half]) => half)).toEqual([SIDE, MAIN]);
  });

  it("knows no number of halves, order or app half", () => {
    const board = testBoard();
    board.halves.push({ ...board.halves[1], id: 7, name: "pad" });
    board.flashOrder = [7, 0, 1];
    const f = flow().toEnter({ board, appHalf: SIDE, isAppHalfCurrent: true });

    for (const half of [7, 0]) {
      f.scan().info(undefined).scan({ [half]: "one" }).scan({ [half]: "one" });
      f.written(COMPLETE).scan();
    }

    expect(f.writes().map(([half]) => half)).toEqual([7, 0]);
    expect(resultLines(f.run)).toEqual([
      "Pad half: copied completely.",
      "Main half: copied completely.",
      "Side half: already had this version.",
    ]);
  });
});
