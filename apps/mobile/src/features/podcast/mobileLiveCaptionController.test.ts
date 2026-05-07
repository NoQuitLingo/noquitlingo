import { describe, expect, it, vi } from "vitest";

import {
  MobileLiveCaptionController,
  appendMobileRealtimeCaptionProvider,
  getMobileLiveCaptionAvailability,
  resolveMobileRealtimeCaptionWsUrl,
  type MobileLiveCaptionAudioSample,
  type MobileLiveCaptionWebSocket,
} from "./mobileLiveCaptionController";

const WS_CONNECTING = 0;
const WS_OPEN = 1;

class FakeWebSocket implements MobileLiveCaptionWebSocket {
  readyState = WS_CONNECTING;
  sent: string[] = [];
  closed = false;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null = null;

  send(data: string) {
    this.sent.push(data);
  }

  close() {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.();
  }

  closeFromServer(code = 1011, reason = "upstream failed") {
    this.closed = true;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }

  open() {
    this.readyState = WS_OPEN;
    this.onopen?.();
  }

  receive(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

function createSample(frames: number[]): MobileLiveCaptionAudioSample {
  return {
    channels: [{ frames }],
    timestamp: 1,
  };
}

function createControllerHarness(
  sampleSubscriptionOverrides: Record<string, unknown> = {},
) {
  const statuses: string[] = [];
  const deltas: string[] = [];
  const finals: Array<string | undefined> = [];
  const errors: string[] = [];
  const unavailable: string[] = [];
  const clearPartial = vi.fn();
  const removeSampleListener = vi.fn();
  let sampleListener: ((sample: MobileLiveCaptionAudioSample) => void) | null =
    null;
  let socket: FakeWebSocket | null = null;

  const controller = new MobileLiveCaptionController({
    wsUrl: "ws://caption.test/v1/realtime",
    createWebSocket: vi.fn(() => {
      socket = new FakeWebSocket();
      return socket;
    }),
    startAudioSampleStream: vi.fn((listener) => {
      sampleListener = listener;
      return { remove: removeSampleListener, ...sampleSubscriptionOverrides };
    }),
    canStartLiveCaptions: () => true,
    onStatus: (status) => statuses.push(status),
    onDelta: (delta) => deltas.push(delta),
    onDone: (text) => finals.push(text),
    onError: (message) => errors.push(message),
    onUnavailable: (message) => unavailable.push(message),
    onClearPartial: clearPartial,
  });

  return {
    controller,
    get socket() {
      if (!socket) throw new Error("socket not created");
      return socket;
    },
    get sampleListener() {
      if (!sampleListener) throw new Error("sample listener not registered");
      return sampleListener;
    },
    statuses,
    deltas,
    finals,
    errors,
    unavailable,
    clearPartial,
    removeSampleListener,
  };
}

describe("mobile live caption controller", () => {
  it("starts by connecting to realtime captions and then listening to audio samples", async () => {
    const harness = createControllerHarness();

    const startPromise = harness.controller.start();
    expect(harness.statuses).toEqual(["connecting"]);

    harness.socket.open();
    await startPromise;

    expect(harness.statuses).toEqual(["connecting", "listening"]);
    expect(JSON.parse(harness.socket.sent[0] || "{}")).toMatchObject({
      type: "session.update",
    });
    expect(JSON.parse(harness.socket.sent[1] || "{}")).toEqual({
      type: "input_audio_buffer.commit",
      final: false,
    });
  });

  it("forwards caption deltas and final captions without closing the realtime stream", async () => {
    const harness = createControllerHarness();

    const startPromise = harness.controller.start();
    harness.socket.open();
    await startPromise;

    harness.socket.receive({ type: "transcription.delta", delta: "hello" });
    harness.socket.receive({ type: "transcription.done", text: "Final line." });

    expect(harness.deltas).toEqual(["hello"]);
    expect(harness.finals).toEqual(["Final line."]);
    expect(harness.removeSampleListener).not.toHaveBeenCalled();
  });

  it("reports unexpected realtime socket closes as Live CC errors", async () => {
    const harness = createControllerHarness();

    const startPromise = harness.controller.start();
    harness.socket.open();
    await startPromise;

    harness.socket.closeFromServer(1011, "Realtime caption proxy failed");

    expect(harness.errors).toEqual([
      "Realtime caption connection closed: Realtime caption proxy failed",
    ]);
    expect(harness.removeSampleListener).toHaveBeenCalledOnce();
  });

  it("accepts OpenAI-style realtime transcript event names", async () => {
    const harness = createControllerHarness();

    const startPromise = harness.controller.start();
    harness.socket.open();
    await startPromise;

    harness.socket.receive({
      type: "response.audio_transcript.delta",
      delta: "mobile ",
    });
    harness.socket.receive({
      type: "conversation.item.input_audio_transcription.completed",
      transcript: "mobile transcript",
    });

    expect(harness.deltas).toEqual(["mobile "]);
    expect(harness.finals).toEqual(["mobile transcript"]);
  });

  it("pauses audio sample forwarding without closing the caption session", async () => {
    const harness = createControllerHarness();

    const startPromise = harness.controller.start();
    harness.socket.open();
    await startPromise;

    harness.controller.pause();
    const sentWhilePaused = harness.socket.sent.length;
    harness.sampleListener(createSample([0, 0.25, 0.5, 0.25]));

    expect(harness.statuses.at(-1)).toBe("paused");
    expect(harness.socket.sent).toHaveLength(sentWhilePaused);

    harness.controller.resume();
    harness.sampleListener(createSample([0, 0.25, 0.5, 0.25]));

    expect(harness.statuses.at(-1)).toBe("listening");
    expect(JSON.parse(harness.socket.sent.at(-1) || "{}")).toMatchObject({
      type: "input_audio_buffer.append",
    });
  });

  it("forwards pause and resume controls to native sample streams", async () => {
    const pauseStream = vi.fn();
    const resumeStream = vi.fn();
    const harness = createControllerHarness({
      pause: pauseStream,
      resume: resumeStream,
    });

    const startPromise = harness.controller.start();
    harness.socket.open();
    await startPromise;

    harness.controller.pause();
    harness.controller.resume();

    expect(pauseStream).toHaveBeenCalledOnce();
    expect(resumeStream).toHaveBeenCalledOnce();
  });

  it("clears partial captions and re-anchors the stream on seek", async () => {
    const harness = createControllerHarness();

    const startPromise = harness.controller.start();
    harness.socket.open();
    await startPromise;

    harness.controller.seek(30);

    expect(harness.clearPartial).toHaveBeenCalledOnce();
    expect(JSON.parse(harness.socket.sent.at(-1) || "{}")).toEqual({
      type: "input_audio_buffer.commit",
      final: false,
    });
  });

  it("forwards seek, caption offset, and playback-rate changes to native streams", async () => {
    const seekStream = vi.fn();
    const setCaptionLookaheadSeconds = vi.fn();
    const setPlaybackRate = vi.fn();
    const harness = createControllerHarness({
      seek: seekStream,
      setCaptionLookaheadSeconds,
      setPlaybackRate,
    });

    const startPromise = harness.controller.start();
    harness.socket.open();
    await startPromise;

    harness.controller.seek(42);
    harness.controller.setCaptionLookaheadSeconds(4.5);
    harness.controller.setPlaybackRate(1.25);

    expect(seekStream).toHaveBeenCalledWith(42);
    expect(setCaptionLookaheadSeconds).toHaveBeenCalledWith(4.5);
    expect(setPlaybackRate).toHaveBeenCalledWith(1.25);
  });

  it("stops by committing the realtime buffer and removing the sample listener", async () => {
    const harness = createControllerHarness();

    const startPromise = harness.controller.start();
    harness.socket.open();
    await startPromise;

    await harness.controller.stop();

    expect(JSON.parse(harness.socket.sent.at(-1) || "{}")).toEqual({
      type: "input_audio_buffer.commit",
      final: true,
    });
    expect(harness.removeSampleListener).toHaveBeenCalledOnce();
    expect(harness.statuses.at(-1)).toBe("idle");
  });

  it("does not open the realtime socket for ineligible audio sources", async () => {
    const socketFactory = vi.fn(() => new FakeWebSocket());
    const unavailable: string[] = [];
    const controller = new MobileLiveCaptionController({
      wsUrl: "ws://caption.test/v1/realtime",
      createWebSocket: socketFactory,
      startAudioSampleStream: vi.fn(() => null),
      canStartLiveCaptions: () => false,
      unavailableMessage: "Live CC requires a playable audio source.",
      onStatus: vi.fn(),
      onDelta: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
      onUnavailable: (message) => unavailable.push(message),
      onClearPartial: vi.fn(),
    });

    await controller.start();

    expect(socketFactory).not.toHaveBeenCalled();
    expect(unavailable).toEqual([
      "Live CC requires a playable audio source.",
    ]);
  });

  it("requires a playable audio source and supported audio sampling before enabling Live CC", () => {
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
    ).toEqual({
      canStartLiveCaptions: true,
      unavailableMessage: undefined,
    });
  });

  it("adds selected provider to mobile realtime caption urls", () => {
    expect(
      appendMobileRealtimeCaptionProvider(
        "ws://caption.test/api/realtime-captions/ws",
        "fun_asr",
      ),
    ).toBe("ws://caption.test/api/realtime-captions/ws?provider=fun_asr");
  });

  it("resolves mobile realtime caption urls with provider and upstream", () => {
    expect(
      resolveMobileRealtimeCaptionWsUrl({
        apiBaseUrl: "https://app.example.com",
        provider: "fun_asr",
        upstreamUrl: "ws://127.0.0.1:8001/v1/realtime",
      }),
    ).toBe(
      "wss://app.example.com/api/realtime-captions/ws?provider=fun_asr&upstream_url=ws%3A%2F%2F127.0.0.1%3A8001%2Fv1%2Frealtime",
    );
  });
});
