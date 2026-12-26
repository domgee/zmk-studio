import { describe, expect, it } from "vitest";
import { TARGET } from "../test/testBoard";
import { compareFirmware } from "./version";

describe("compareFirmware", () => {
  const firmware = (buildId: string, builtAt: number) => ({
    firmware: { ...TARGET, buildId, builtAt },
  });

  it.each([
    ["same", firmware(TARGET.buildId, TARGET.builtAt)],
    // Trust the build id over the time
    ["same", firmware(TARGET.buildId, 1)],
    ["behind", firmware("other", TARGET.builtAt - 1)],
    ["newer", firmware("other", TARGET.builtAt + 1)],
    ["different", firmware("other", TARGET.builtAt)],
    ["release1", {}],
    ["foreign", null],
  ])("gives %s", (expected, info) => {
    expect(compareFirmware(info, TARGET)).toBe(expected);
  });
});
