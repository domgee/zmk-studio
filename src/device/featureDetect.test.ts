import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ErrorConditions,
  MetaError,
  NoResponseError,
  type RpcConnection,
  RpcTimeoutError,
} from "@zmkfirmware/zmk-studio-ts-client";
import {
  FeatureId,
  Info,
} from "@zmkfirmware/zmk-studio-ts-client/settings";

const call_rpc = vi.hoisted(() => vi.fn());
vi.mock("../rpc/logging", () => ({ call_rpc }));

import { infoWithDualFunction, infoWithLed } from "../test/fakeKeyboard";
import { hasFeature, readSettingsInfo, supportsLed } from "./featureDetect";

const conn = {} as RpcConnection;

describe("readSettingsInfo", () => {
  beforeEach(() => {
    call_rpc.mockReset();
  });

  it("returns what the keyboard reports", async () => {
    const info = Info.fromPartial({
      features: [{ id: FeatureId.FEATURE_COMBOS, slotCount: 32 }],
    });
    call_rpc.mockResolvedValue({ settings: { getInfo: info } });

    const result = await readSettingsInfo(conn);

    expect(result).toBe(info);
    expect(hasFeature(result, FeatureId.FEATURE_COMBOS)).toBe(true);
    expect(hasFeature(result, FeatureId.FEATURE_KEYMAP)).toBe(false);
  });

  it("returns null for a firmware without the service", async () => {
    call_rpc.mockRejectedValue(new MetaError(ErrorConditions.RPC_NOT_FOUND));

    const result = await readSettingsInfo(conn);

    expect(result).toBeNull();
    expect(hasFeature(result, FeatureId.FEATURE_COMBOS)).toBe(false);
  });

  it("does not take a reply without the info for a missing service", async () => {
    call_rpc.mockResolvedValue({ settings: {} });

    await expect(readSettingsInfo(conn)).rejects.toBeInstanceOf(
      NoResponseError
    );
  });

  it("throws other errors", async () => {
    const timeout = new RpcTimeoutError(10);
    call_rpc.mockRejectedValue(timeout);

    await expect(readSettingsInfo(conn)).rejects.toBe(timeout);
  });
});

describe("supportsLed", () => {
  it("needs the colours, the palette and the options in a known format", () => {
    expect(supportsLed(infoWithLed())).toBe(true);
    expect(supportsLed(infoWithDualFunction())).toBe(false);
    expect(supportsLed(null)).toBe(false);

    const newer = infoWithLed();
    newer.features.at(-1)!.formatVersion = 2;
    expect(supportsLed(newer)).toBe(false);

    const partial = infoWithLed();
    partial.features.pop();
    expect(supportsLed(partial)).toBe(false);
  });
});
