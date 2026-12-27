// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { LedPreviewResponse } from "@zmkfirmware/zmk-studio-ts-client/settings";
import { FakeKeyboard, infoWithLed, LED_KEY_COUNT } from "../test/fakeKeyboard";

const call_rpc = vi.hoisted(() => vi.fn());
vi.mock("../rpc/logging", () => ({ call_rpc }));

import { TransportError } from "../rpc/errors";
import { createLedPreview, type LedPreview } from "./useLedPreview";

const { LED_PREVIEW_ERR_GENERIC, LED_PREVIEW_OK } = LedPreviewResponse;

let keyboard: FakeKeyboard;
let preview: LedPreview;
const report = vi.fn();

const flush = () => new Promise((r) => setTimeout(r));
const holdPreviews = () => keyboard.delay((r) => !!r.settings?.ledPreview);

beforeEach(() => {
  call_rpc.mockReset();
  report.mockReset();
  keyboard = new FakeKeyboard(LED_KEY_COUNT);
  keyboard.info = infoWithLed();
  call_rpc.mockImplementation(keyboard.call);
  preview = createLedPreview(keyboard.conn, report);
});

describe("the preview of a layer", () => {
  it("starts, follows the layer and ends", async () => {
    preview.show(0);
    await flush();
    preview.show(1);
    await flush();
    expect(keyboard.previewLayer).toBe(1);

    await preview.stop();

    expect(keyboard.previewLayer).toBeUndefined();
    expect(keyboard.previews()).toEqual([0, 1, undefined]);
  });

  it("sends nothing to end what never began", async () => {
    await preview.stop();
    preview.mayHaveEnded();
    await preview.stop();

    expect(keyboard.previews()).toEqual([]);
  });

  it("ends once what an earlier app left", async () => {
    keyboard.previewLayer = 1;

    preview.endEarlier();
    preview.endEarlier();
    await flush();
    preview.endEarlier();
    await flush();

    expect(keyboard.previewLayer).toBeUndefined();
    expect(keyboard.previews()).toEqual([undefined]);
  });

  it("takes the place of what an earlier app left", async () => {
    keyboard.previewLayer = 1;

    preview.show(0);
    preview.endEarlier();
    await flush();
    preview.endEarlier();
    await flush();

    expect(keyboard.previews()).toEqual([0]);
  });

  it("waits for the end of what an earlier app left", async () => {
    keyboard.previewLayer = 1;
    const answer = holdPreviews();

    preview.endEarlier();
    preview.show(0);
    await flush();
    expect(call_rpc).toHaveBeenCalledTimes(1);
    answer();
    await flush();

    expect(keyboard.previews()).toEqual([undefined, 0]);
    expect(keyboard.previewLayer).toBe(0);
  });

  it("sends one request at a time, and only the last of quick changes", async () => {
    const answer = holdPreviews();
    preview.show(0);
    preview.show(1);
    preview.stop();
    preview.show(1);
    await flush();
    expect(call_rpc).toHaveBeenCalledTimes(1);

    answer();
    await flush();

    expect(keyboard.previews()).toEqual([0, 1]);
  });

  it("goes on after a quick close and open", async () => {
    preview.show(1);
    await flush();
    const answer = holdPreviews();
    const stopped = preview.stop();
    preview.show(1);
    answer();
    await stopped;

    expect(keyboard.previews()).toEqual([1, undefined, 1]);
    expect(keyboard.previewLayer).toBe(1);
  });

  it("tries a failed end once more, and says nothing", async () => {
    preview.show(1);
    await flush();
    keyboard.previewStatus = LED_PREVIEW_ERR_GENERIC;

    await preview.stop();
    expect(keyboard.previewLayer).toBeUndefined();
    expect(keyboard.previews()).toEqual([1, undefined, undefined]);
    expect(report).not.toHaveBeenCalled();
  });

  it("stops trying after the second failed end, and tries again at the next stop", async () => {
    preview.show(1);
    await flush();
    call_rpc.mockImplementation(async () => ({
      settings: { ledPreview: LED_PREVIEW_ERR_GENERIC },
    }));

    await preview.stop();
    expect(call_rpc).toHaveBeenCalledTimes(3);

    call_rpc.mockImplementation(keyboard.call);
    await preview.leave();
    expect(keyboard.previewLayer).toBeUndefined();
    expect(call_rpc).toHaveBeenCalledTimes(4);
  });

  it("counts failed ends again after another layer was shown", async () => {
    preview.show(1);
    await flush();
    const answers = [
      () => {
        preview.show(0);
        return LED_PREVIEW_ERR_GENERIC;
      },
      () => {
        preview.stop();
        return LED_PREVIEW_OK;
      },
      () => LED_PREVIEW_ERR_GENERIC,
      () => LED_PREVIEW_OK,
    ];
    call_rpc.mockImplementation(async () => {
      // Answer later, as a keyboard does
      await flush();
      return { settings: { ledPreview: answers.shift()?.() } };
    });

    await preview.stop();

    expect(
      call_rpc.mock.calls.map(([, { settings }]) => settings.ledPreview.active)
    ).toEqual([true, false, true, false, false]);
  });

  it("shows nothing anymore once the app leaves", async () => {
    preview.show(0);
    await flush();
    const answer = holdPreviews();
    const left = preview.leave();
    preview.mayHaveEnded();
    preview.show(1);
    answer();
    await left;
    preview.show(1);
    await flush();

    expect(keyboard.previewLayer).toBeUndefined();
    expect(keyboard.previews().at(-1)).toBeUndefined();
    expect(keyboard.previews()).not.toContain(1);
  });

  it("tells once when a layer cannot be shown, and still ends", async () => {
    keyboard.previewStatus = LED_PREVIEW_ERR_GENERIC;

    preview.show(1);
    await flush();
    await preview.stop();

    expect(report).toHaveBeenCalledTimes(1);
    expect(keyboard.previews()).toEqual([1, undefined]);
  });

  it("ignores the late failure of a layer that is not wanted anymore", async () => {
    keyboard.previewStatus = LED_PREVIEW_ERR_GENERIC;
    const answer = holdPreviews();

    preview.show(0);
    preview.show(1);
    answer();
    await flush();

    expect(report).not.toHaveBeenCalled();
    expect(keyboard.previewLayer).toBe(1);
  });

  it("has nothing to end after the keyboard locked, also with a late answer", async () => {
    const answer = holdPreviews();
    preview.show(1);
    preview.ended();
    answer();
    await flush();
    await preview.stop();
    expect(keyboard.previews()).toEqual([1]);

    preview.show(1);
    await flush();
    expect(keyboard.previews()).toEqual([1, 1]);
  });

  it("is asked for again after the keyboard loaded other settings", async () => {
    preview.show(1);
    await flush();

    preview.mayHaveEnded();
    preview.show(1);
    await flush();

    expect(keyboard.previews()).toEqual([1, 1]);
  });

  it("does not try again without a connection", async () => {
    preview.show(1);
    await flush();
    call_rpc.mockRejectedValue(new TransportError("gone"));

    await preview.stop();

    expect(call_rpc).toHaveBeenCalledTimes(2);
    expect(report).not.toHaveBeenCalled();
  });
});
