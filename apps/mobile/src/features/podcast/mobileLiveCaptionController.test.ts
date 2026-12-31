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
  isPlaybackActive = () => true,
  configureClient: (client: FakeCaptionClient) => void = () => {},
) {
  const canOpen = vi.fn(() => true);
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

  const startAudioSampleStream = vi.fn<
    ConstructorParameters<
      typeof MobileLiveCaptionController
    >[0]["startAudioSampleStream"]
  >((listener) => {
    sampleListener = listener;
    return { remove: removeSampleListener, ...sampleSubscriptionOverrides };
  });
  const controller = new MobileLiveCaptionController({
    createCaptionClient: (callbacks) => {
      const client = new FakeCaptionClient(callbacks);
      configureClient(client);
      clients.push(client);
      return client;
    },
    startAudioSampleStream,
    canOpen,
    canStartLiveCaptions: () => true,
    isPlaybackActive,
    onStatus: (status) => statuses.push(status),
    onPartial: (text) => partials.push(text),
    onDone: (text) => finals.push(text),
    onError: (message) => errors.push(message),
    onUnavailable: (message) => unavailable.push(message),
    onClearPartial: clearPartial,
  });

  return {
    controller,
    canOpen,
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
    startAudioSampleStream,
  };
}

describe("mobile live caption controller", () => {
  it("starts the provider-neutral session before listening to audio samples", async () => {
    const harness = createControllerHarness();

    await harness.controller.start();

    expect(harness.client.connect.mock.calls[0][0]).toBe("continuous");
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

    expect(harness.errors).toEqual(["caption_connection_closed"]);
    expect(harness.removeSampleListener).toHaveBeenCalledOnce();
  });

  it("finishes the previous input before resuming and ignores retired callbacks", async () => {
    const harness = createControllerHarness();
    await harness.controller.start();
    const previous = harness.client;
    let finish!: () => void;
    const complete = previous.finishInput.getMockImplementation()!;
    previous.finishInput.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => resolve(complete());
        }),
    );

    harness.controller.pause();
    expect(previous.finishInput).toHaveBeenCalledOnce();
    expect(previous.disconnect).not.toHaveBeenCalled();
    expect(harness.statuses.at(-1)).toBe("paused");
    harness.sampleListener(createSample([0, 0.25, 0.5, 0.25]));
    expect(previous.sendAudio).not.toHaveBeenCalled();
    // Replay the error from the real-device idle session after it is retired.
    previous.callbacks.onError?.({
      type: "error",
      code: "provider_protocol_error",
      message: "realtime_caption_error",
      retryable: false,
    });
    previous.callbacks.onDisconnect?.();
    expect(harness.errors).toEqual([]);
    expect(harness.removeSampleListener).not.toHaveBeenCalled();

    harness.controller.resume();
    expect(harness.clients).toHaveLength(1);
    finish();
    await vi.waitFor(() => expect(harness.statuses.at(-1)).toBe("listening"));
    expect(previous.disconnect).toHaveBeenCalledOnce();
    expect(harness.finals).toEqual([]);
    expect(harness.clients).toHaveLength(2);
    harness.sampleListener(createSample([0, 0.25, 0.5, 0.25]));
    expect(harness.client.sendAudio).toHaveBeenCalledWith(
      expect.any(ArrayBuffer),
    );
    await harness.controller.dispose();
  });

  it("bounds a stuck finish and never resumes a superseded generation", async () => {
    vi.useFakeTimers();
    try {
      const harness = createControllerHarness();
      await harness.controller.start();
      const previous = harness.client;
      previous.finishInput.mockImplementationOnce(() => new Promise(() => {}));
      harness.controller.pause();
      harness.controller.resume();
      harness.controller.pause();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(previous.disconnect).toHaveBeenCalledOnce();
      expect(harness.clients).toHaveLength(1);
      expect(harness.statuses.at(-1)).toBe("paused");
      await harness.controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not open an idle connection when enabled while audio is paused or finished", async () => {
    const harness = createControllerHarness({}, () => false);
    await harness.controller.start();
    expect(harness.clients).toHaveLength(0);
    expect(harness.statuses).toEqual(["paused"]);
    harness.controller.seek(0);
    expect(harness.clients).toHaveLength(0);

    harness.controller.resume();
    await vi.waitFor(() => expect(harness.statuses.at(-1)).toBe("listening"));
    expect(harness.clients).toHaveLength(1);
    harness.sampleListener(createSample([0, 0.25, 0.5, 0.25]));
    expect(harness.client.sendAudio).toHaveBeenCalledOnce();
    await harness.controller.dispose();
  });

  it("does not open a new socket on resume after the offer expired", async () => {
    const harness = createControllerHarness();
    await harness.controller.start();
    harness.controller.pause();
    harness.canOpen.mockReturnValue(false);
    harness.controller.resume();
    expect(harness.clients).toHaveLength(1);
    expect(harness.statuses.at(-1)).toBe("idle");
    expect(harness.errors).toEqual([]);
  });

  it("ignores an interrupted startup after a newer resume has connected", async () => {
    let rejectFirst!: (error: Error) => void;
    let first = true;
    const harness = createControllerHarness(
      {},
      () => true,
      (client) => {
        if (!first) return;
        first = false;
        client.connect.mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectFirst = reject;
            }),
        );
      },
    );
    const starting = harness.controller.start();
    harness.controller.pause();
    harness.controller.resume();
    await vi.waitFor(() => expect(harness.statuses.at(-1)).toBe("listening"));
    rejectFirst(new Error("cancelled"));
    await starting;
    expect(harness.statuses.at(-1)).toBe("listening");
    expect(harness.errors).toEqual([]);
    expect(harness.startAudioSampleStream).toHaveBeenCalledOnce();
    await harness.controller.dispose();
  });

  it("reuses a pending native sample subscription across pause and resume", async () => {
    const harness = createControllerHarness();
    const remove = vi.fn();
    let resolveSamples!: (subscription: { remove: () => void }) => void;
    harness.startAudioSampleStream.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSamples = resolve;
        }),
    );
    const starting = harness.controller.start();
    await vi.waitFor(() =>
      expect(harness.startAudioSampleStream).toHaveBeenCalledOnce(),
    );
    harness.controller.pause();
    harness.controller.resume();
    await vi.waitFor(() => expect(harness.clients).toHaveLength(2));
    resolveSamples({ remove });
    await starting;
    await vi.waitFor(() => expect(harness.statuses.at(-1)).toBe("listening"));
    expect(harness.startAudioSampleStream).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
    await harness.controller.dispose();
    expect(remove).toHaveBeenCalledOnce();
  });

  it("removes a late native sample subscription after disposal without reopening captions", async () => {
    const harness = createControllerHarness();
    const remove = vi.fn();
    let resolveSamples!: (subscription: { remove: () => void }) => void;
    harness.startAudioSampleStream.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveSamples = resolve;
        }),
    );
    const starting = harness.controller.start();
    await vi.waitFor(() =>
      expect(harness.startAudioSampleStream).toHaveBeenCalledOnce(),
    );
    await harness.controller.dispose();
    resolveSamples({ remove });
    await starting;
    harness.controller.resume();
    expect(harness.statuses).not.toContain("listening");
    expect(remove).toHaveBeenCalledOnce();
    expect(harness.clients).toHaveLength(1);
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
    await vi.waitFor(() => expect(harness.statuses.at(-1)).toBe("listening"));
    harness.controller.seek(42);
    await vi.waitFor(() => expect(harness.clients).toHaveLength(3));
    harness.controller.setCaptionLookaheadSeconds(4.5);
    await vi.waitFor(() => expect(harness.clients).toHaveLength(4));
    harness.controller.setPlaybackRate(1.25);

    expect(pause).toHaveBeenCalledOnce();
    expect(resume).toHaveBeenCalledOnce();
    expect(seek).toHaveBeenCalledWith(42);
    expect(setCaptionLookaheadSeconds).toHaveBeenCalledWith(4.5);
    expect(setPlaybackRate).toHaveBeenCalledWith(1.25);
    expect(harness.clearPartial).toHaveBeenCalledTimes(2);
  });

  it("detaches playback immediately but waits for settlement on disposal", async () => {
    const harness = createControllerHarness();
    await harness.controller.start();
    const client = harness.client;
    const finish = client.finishInput.getMockImplementation()!;
    let release!: () => void;
    client.finishInput.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve(finish());
        }),
    );
    const restart = vi.fn();
    const disposed = harness.controller.dispose().then(restart);
    await Promise.resolve();
    expect(harness.removeSampleListener).toHaveBeenCalledOnce();
    expect(client.disconnect).not.toHaveBeenCalled();
    expect(restart).not.toHaveBeenCalled();
    release();
    await disposed;
    expect(client.disconnect).toHaveBeenCalledOnce();
    expect(harness.finals).toEqual([]);
  });

  it("cancels a pending reconnect before native sample removal finishes", async () => {
    let release!: () => void;
    const harness = createControllerHarness({
      remove: () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    });
    await harness.controller.start();
    harness.controller.seek(5);
    await vi.waitFor(() => expect(harness.clients).toHaveLength(2));
    harness.client.connectionState = "connecting";
    const stopped = harness.controller.stop();
    expect(harness.client.disconnect).toHaveBeenCalledOnce();
    release();
    await stopped;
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
      unavailableReason: "missing-source",
    });
    expect(
      getMobileLiveCaptionAvailability({
        hasAudioSource: true,
        isAudioSamplingAvailable: false,
      }),
    ).toEqual({
      canStartLiveCaptions: false,
      unavailableReason: "unsupported-device",
    });
    expect(
      getMobileLiveCaptionAvailability({
        hasAudioSource: true,
        isAudioSamplingAvailable: true,
      }),
    ).toEqual({ canStartLiveCaptions: true });
  });
});
