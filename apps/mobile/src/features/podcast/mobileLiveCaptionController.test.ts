import { Buffer } from "buffer";
import { describe, expect, it, vi } from "vitest";

import type {
  CaptionCompletedEvent,
  RealtimeCaptionClientCallbacks,
  RealtimeCaptionConnectionState,
} from "../../services/voice/RealtimeCaptionClient";
import {
  MobileLiveCaptionController,
  getMobileLiveCaptionAvailability,
  type MobileLiveCaptionAudioInput,
  type MobileLiveCaptionAudioSample,
} from "./mobileLiveCaptionController";

class FakeCaptionClient {
  connectionState: RealtimeCaptionConnectionState = "disconnected";
  connect = vi.fn(async (mode: "continuous") => {
    this.connectionState = "ready";
    return { mode };
  });
  disconnect = vi.fn(() => {
    this.connectionState = "disconnected";
  });
  sendAudio = vi.fn();
  finishInput = vi.fn(async () => {
    const event: CaptionCompletedEvent = {
      type: "session.completed",
      text: "Final line.",
      reason: "client_stop",
    };
    this.connectionState = "closing";
    this.callbacks.onCompleted?.(event);
    return event;
  });

  constructor(readonly callbacks: RealtimeCaptionClientCallbacks) {}
}

function createSample(frames: number[]): MobileLiveCaptionAudioSample {
  return { channels: [{ frames }], timestamp: 1 };
}

function createControllerHarness(
  sampleSubscriptionOverrides: Record<string, unknown> = {},
) {
  const statuses: string[] = [];
  const partials: string[] = [];
  const finals: Array<string | undefined> = [];
  const errors: string[] = [];
  const unavailable: string[] = [];
  const clients: FakeCaptionClient[] = [];
  const clearPartial = vi.fn();
  const removeSampleListener = vi.fn();
  let sampleListener: ((sample: MobileLiveCaptionAudioInput) => void) | null =
    null;

  const controller = new MobileLiveCaptionController({
    createCaptionClient: (callbacks) => {
      const client = new FakeCaptionClient(callbacks);
      clients.push(client);
      return client;
    },
    startAudioSampleStream: vi.fn((listener) => {
      sampleListener = listener;
      return { remove: removeSampleListener, ...sampleSubscriptionOverrides };
    }),
    canStartLiveCaptions: () => true,
    onStatus: (status) => statuses.push(status),
    onPartial: (text) => partials.push(text),
    onDone: (text) => finals.push(text),
    onError: (message) => errors.push(message),
    onUnavailable: (message) => unavailable.push(message),
    onClearPartial: clearPartial,
  });

  return {
    controller,
    clients,
    get client() {
      const client = clients.at(-1);
      if (!client) throw new Error("caption client not created");
      return client;
    },
    get sampleListener() {
      if (!sampleListener) throw new Error("sample listener not registered");
      return sampleListener;
    },
    statuses,
    partials,
    finals,
    errors,
    unavailable,
    clearPartial,
    removeSampleListener,
  };
}

describe("mobile live caption controller", () => {
  it("starts the provider-neutral session before listening to audio samples", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();

    expect(harness.client.connect).toHaveBeenCalledWith("continuous");
    expect(harness.statuses).toEqual(["connecting", "listening"]);
  });

  it("replaces corrected partial snapshots and reports completion", async () => {
    const harness = createControllerHarness();
    await harness.controller.start();

    harness.client.callbacks.onPartial?.({
      type: "transcript.partial",
      segment_id: 1,
      revision: 1,
      text: "I can",
    });
    harness.client.callbacks.onPartial?.({
      type: "transcript.partial",
      segment_id: 1,
      revision: 2,
      text: "I can't",
    });
    harness.client.callbacks.onCompleted?.({
      type: "session.completed",
      text: "I can't.",
      reason: "provider_end",
    });

    expect(harness.partials).toEqual(["I can", "I can't"]);
    expect(harness.finals).toEqual(["I can't."]);
    expect(harness.removeSampleListener).toHaveBeenCalledOnce();
  });

  it("reports unexpected caption disconnects as Live CC errors", async () => {
    const harness = createControllerHarness();
    await harness.controller.start();

    harness.client.callbacks.onDisconnect?.();

    expect(harness.errors).toEqual([
      "The live caption connection closed unexpectedly. Try again.",
    ]);
    expect(harness.removeSampleListener).toHaveBeenCalledOnce();
  });

  it("pauses binary PCM forwarding without closing the caption session", async () => {
    const harness = createControllerHarness();
    await harness.controller.start();

    harness.controller.pause();
    harness.sampleListener(createSample([0, 0.25, 0.5, 0.25]));
    expect(harness.client.sendAudio).not.toHaveBeenCalled();

    harness.controller.resume();
    harness.sampleListener(createSample([0, 0.25, 0.5, 0.25]));
    expect(harness.statuses.at(-1)).toBe("listening");
    expect(harness.client.sendAudio).toHaveBeenCalledWith(
      expect.any(ArrayBuffer),
    );
  });

  it("decodes native PCM chunks and sends binary rather than Base64 JSON", async () => {
    const harness = createControllerHarness();
    await harness.controller.start();
    const pcm = new Int16Array([1, -1, 2]);

    harness.sampleListener({
      channelCount: 1,
      pcm16Base64: Buffer.from(pcm.buffer).toString("base64"),
      sampleRate: 16_000,
      mediaStartTime: 0,
      mediaEndTime: 0.0001875,
    });

    const sent = harness.client.sendAudio.mock.calls[0][0] as ArrayBuffer;
    expect([...new Int16Array(sent)]).toEqual([1, -1, 2]);
  });

  it("forwards pause, resume, seek, lookahead, and rate controls", async () => {
    const pause = vi.fn();
    const resume = vi.fn();
    const seek = vi.fn();
    const setCaptionLookaheadSeconds = vi.fn();
    const setPlaybackRate = vi.fn();
    const harness = createControllerHarness({
      pause,
      resume,
      seek,
      setCaptionLookaheadSeconds,
      setPlaybackRate,
    });
    await harness.controller.start();

    harness.controller.pause();
    harness.controller.resume();
    harness.controller.seek(42);
    await vi.waitFor(() => expect(harness.clients).toHaveLength(2));
    harness.controller.setCaptionLookaheadSeconds(4.5);
    await vi.waitFor(() => expect(harness.clients).toHaveLength(3));
    harness.controller.setPlaybackRate(1.25);

    expect(pause).toHaveBeenCalledOnce();
    expect(resume).toHaveBeenCalledOnce();
    expect(seek).toHaveBeenCalledWith(42);
    expect(setCaptionLookaheadSeconds).toHaveBeenCalledWith(4.5);
    expect(setPlaybackRate).toHaveBeenCalledWith(1.25);
    expect(harness.clearPartial).toHaveBeenCalledTimes(2);
  });

  it("stops by finalizing input and removing the sample listener", async () => {
    const harness = createControllerHarness();
    await harness.controller.start();

    await harness.controller.stop();

    expect(harness.client.finishInput).toHaveBeenCalledOnce();
    expect(harness.removeSampleListener).toHaveBeenCalledOnce();
    expect(harness.statuses.at(-1)).toBe("idle");
  });

  it("does not create a caption client for ineligible audio sources", async () => {
    const createCaptionClient = vi.fn();
    const unavailable: string[] = [];
    const controller = new MobileLiveCaptionController({
      createCaptionClient,
      startAudioSampleStream: vi.fn(() => null),
      canStartLiveCaptions: () => false,
      unavailableMessage: "Live CC requires a playable audio source.",
      onStatus: vi.fn(),
      onPartial: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
      onUnavailable: (message) => unavailable.push(message),
      onClearPartial: vi.fn(),
    });

    await controller.start();

    expect(createCaptionClient).not.toHaveBeenCalled();
    expect(unavailable).toEqual(["Live CC requires a playable audio source."]);
  });

  it("requires a playable source and supported sampling before Live CC", () => {
    expect(
      getMobileLiveCaptionAvailability({
        hasAudioSource: false,
        isAudioSamplingAvailable: true,
      }),
    ).toEqual({
      canStartLiveCaptions: false,
      unavailableMessage: "Live CC requires a playable audio source.",
    });
    expect(
      getMobileLiveCaptionAvailability({
        hasAudioSource: true,
        isAudioSamplingAvailable: false,
      }),
    ).toEqual({
      canStartLiveCaptions: false,
      unavailableMessage: "Live captions are unavailable on this device.",
    });
    expect(
      getMobileLiveCaptionAvailability({
        hasAudioSource: true,
        isAudioSamplingAvailable: true,
      }),
    ).toEqual({ canStartLiveCaptions: true, unavailableMessage: undefined });
  });
});
