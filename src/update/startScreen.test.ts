import { describe, expect, it } from "vitest";
import { TARGET, testBoard } from "../test/testBoard";
import { describeStart, type StartInput } from "./startScreen";

const start = (input: Partial<StartInput> = {}) =>
  describeStart({
    mode: "normal",
    boards: [testBoard()],
    info: { firmware: { ...TARGET, buildId: "old", builtAt: 1_700_000_000 } },
    appHalf: 0,
    isWireless: false,
    ...input,
  });

const text = (input?: Partial<StartInput>) => start(input).lines.join(" ");

const USB_TEXT =
  "Connect both halves to this Mac with USB cables. With one cable, leave it in the main half and choose Update. The app tells you when to move it.";

describe("the start screen", () => {
  it("shows both versions and the cable line for USB", () => {
    expect(start().lines).toEqual([
      expect.stringMatching(/^Keyboard: 2023-11-1\d \d\d:\d\d \(old\)$/),
      expect.stringMatching(
        /^This app: 2027-01-1\d \d\d:\d\d \(aaaaaaaa\.bbbbbbbb\.cccccccc\)$/
      ),
      USB_TEXT,
    ]);
    expect(start().plan).toEqual({
      mode: "normal",
      board: testBoard(),
      appHalf: 0,
      target: TARGET,
      useChosen: false,
      isOlder: false,
      isAppHalfCurrent: false,
    });
  });

  it("asks for the cable in the other half on Bluetooth", () => {
    expect(text({ isWireless: true })).toContain(
      "Connect the side half to this Mac with a USB cable. The app tells you when the main half needs one."
    );
  });

  it("explains the bootloader without a connection", () => {
    const screen = start({ mode: "rescue", info: undefined });

    expect(screen.lines[0]).toBe("No keyboard connected");
    expect(screen.lines.slice(2)).toEqual([
      "Start the bootloader of the half to update:",
      "Side half: Hold D and switch the side half on.",
      "Main half: Hold B and switch the main half on.",
      "The app copies the firmware to the Test Board half it finds in its bootloader, so unplug other keyboards.",
    ]);
    expect(screen.plan).toMatchObject({ mode: "rescue", isOlder: false });
  });

  it("takes release 1 for the only keyboard this app knows", () => {
    expect(start({ info: {} }).lines[0]).toBe(
      "Keyboard: release 1 firmware, no version reported"
    );
    expect(start({ info: {} }).plan).toBeDefined();
  });

  it.each<[string, Partial<StartInput>, RegExp, boolean]>([
    [
      "without a settings service",
      { info: null },
      /This app has no firmware for this keyboard\./,
      false,
    ],
    [
      "for a keyboard this app does not know",
      { info: { firmware: { ...TARGET, board: "else" } } },
      /This app has no firmware for this keyboard\./,
      false,
    ],
    [
      "in an app without any keyboard",
      { boards: [] },
      /This app has no firmware for this keyboard\./,
      false,
    ],
    [
      "while the version is not known",
      { info: undefined },
      /version not known/,
      false,
    ],
    [
      "in an app without firmware",
      { boards: [{ ...testBoard(), firmware: null }] },
      /This app build carries no firmware\. Choose a file\./,
      true,
    ],
  ])("has no Update %s", (_name, input, expected, canChooseFile) => {
    const screen = start(input);

    expect(screen.plan).toBeUndefined();
    expect(screen.lines.join(" ")).toMatch(expected);
    expect(screen.canChooseFile).toBe(canChooseFile);
  });

  it("updates only the other half when the app's half has the build", () => {
    const screen = start({ info: { firmware: TARGET } });

    expect(screen.updateLabel).toBe("Update the side half");
    expect(screen.lines).toContain(
      "The main half has this version. The side half cannot report its version."
    );
    expect(screen.plan?.isAppHalfCurrent).toBe(true);
  });

  it("installs the chosen file, and knows when it is older", () => {
    const identity = { ...TARGET, buildId: "file", builtAt: 1_600_000_000 };
    const screen = start({
      boards: [{ ...testBoard(), firmware: null }],
      chosen: { fileName: "x.uf2", board: "testboard", identity },
    });

    expect(screen.lines[1]).toMatch(/^x\.uf2: 2020-.* \(file\)$/);
    expect(screen.plan).toMatchObject({
      target: identity,
      useChosen: true,
      isOlder: true,
    });
  });

  it("asks which keyboard it is when nothing tells", () => {
    const boards = [testBoard(), { ...testBoard(), board: "b2", name: "Two" }];
    const open = start({ mode: "rescue", boards, info: undefined });
    expect(open.boardChoices).toEqual(boards);
    expect(open.plan).toBeUndefined();

    const picked = { mode: "rescue" as const, boards, pickedBoard: "b2" };
    expect(start({ ...picked, info: undefined }).plan?.board.name).toBe("Two");
    // Trust the keyboard over a pick
    expect(start({ boards, pickedBoard: "b2" }).plan?.board.name).toBe(
      "Test Board"
    );
    expect(start({ boards }).boardChoices).toEqual([]);
  });
});
