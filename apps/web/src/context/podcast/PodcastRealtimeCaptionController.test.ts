import { afterEach, describe, expect, it, vi } from "vitest";

import type {
  CaptionCompletedEvent,
  RealtimeCaptionClientCallbacks,
  RealtimeCaptionConnectionState,
} from "../../api/realtime-captions";
import { PodcastRealtimeCaptionController } from "./PodcastRealtimeCaptionController";

function createFakeCaptionClient() {
  let callbacks: RealtimeCaptionClientCallbacks | null = null;
  let state: RealtimeCaptionConnectionState = "disconnected";
  const completed: CaptionCompletedEvent = {
    type: "session.completed",
    text: "complete transcript",
    reason: "client_stop",
  };
  const client = {
    get connectionState() {
      return state;
    },
    connect: vi.fn(async (mode: "continuous") => {
      state = "ready";
      return { mode };
    }),
    disconnect: vi.fn(() => {
      state = "disconnected";
    }),
    finishInput: vi.fn(async () => {
      state = "closing";
      callbacks?.onCompleted?.(completed);
      return completed;
    }),
    sendAudio: vi.fn(),
  };
  return {
    callbacks: () => callbacks,
    client,
    createCaptionClient: (nextCallbacks: RealtimeCaptionClientCallbacks) => {
      callbacks = nextCallbacks;
      return client;
    },
  };
}

function createFakeAudioContext() {
  const destination = { kind: "destination" };
  const mediaElementSource = {
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  const mediaStreamSource = {
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  const processor = {
    connect: vi.fn(),
    disconnect: vi.fn(),
    onaudioprocess: null as ScriptProcessorNode["onaudioprocess"],
  };
  const silentGain = {
    gain: { value: 1 },
    connect: vi.fn(),
    disconnect: vi.fn(),
  };
  const createMediaElementSource = vi.fn(() => mediaElementSource);
  const createMediaStreamSource = vi.fn(() => mediaStreamSource);
  const createScriptProcessor = vi.fn(() => processor);
  const createGain = vi.fn(() => silentGain);
  const contexts: Array<{
    state: AudioContextState;
    sampleRate: number;
    destination: typeof destination;
    createMediaElementSource: typeof createMediaElementSource;
    createMediaStreamSource: typeof createMediaStreamSource;
    createScriptProcessor: typeof createScriptProcessor;
    createGain: typeof createGain;
    resume: ReturnType<typeof vi.fn>;
    close: ReturnType<typeof vi.fn>;
  }> = [];

  const AudioContextCtor = vi.fn(function (this: (typeof contexts)[number]) {
    this.state = "running";
    this.sampleRate = 48000;
    this.destination = destination;
    this.createMediaElementSource = createMediaElementSource;
    this.createMediaStreamSource = createMediaStreamSource;
    this.createScriptProcessor = createScriptProcessor;
    this.createGain = createGain;
    this.resume = vi.fn(async () => {
      this.state = "running";
    });
    this.close = vi.fn(async () => {
      this.state = "closed";
    });
    contexts.push(this);
  });

  vi.stubGlobal("window", { AudioContext: AudioContextCtor });
  return {
    contexts,
    destination,
    mediaElementSource,
    createMediaElementSource,
    createMediaStreamSource,
  };
}

function createAudioGraph() {
  const graph = {
    chunkHandler: null as
      ((chunk: Float32Array, sampleRate: number) => void) | null,
    cleanup: vi.fn(),
    setAudioChunkHandler: vi.fn(
      (handler: ((chunk: Float32Array, sampleRate: number) => void) | null) => {
        graph.chunkHandler = handler;
      },
    ),
  };
  return graph;
}

describe("PodcastRealtimeCaptionController", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens the provider-neutral continuous caption session", async () => {
    const transport = createFakeCaptionClient();
    const statuses: string[] = [];
    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createCaptionClient: transport.createCaptionClient,
      createAudioGraph: vi.fn(async () => ({
        sampleRate: 48000,
        cleanup: vi.fn(),
        setAudioChunkHandler: vi.fn(),
      })),
      onStatus: (status) => statuses.push(status),
      onPartial: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });

    await controller.start();

    expect(transport.client.connect.mock.calls[0][0]).toBe("continuous");
    expect(statuses).toEqual(["connecting", "listening"]);
  });

  it("replaces partial revisions and reports the completed transcript", async () => {
    const transport = createFakeCaptionClient();
    const onPartial = vi.fn();
    const onDone = vi.fn();
    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createCaptionClient: transport.createCaptionClient,
      createAudioGraph: vi.fn(async () => ({
        sampleRate: 48000,
        cleanup: vi.fn(),
        setAudioChunkHandler: vi.fn(),
      })),
      onStatus: vi.fn(),
      onPartial,
      onDone,
      onError: vi.fn(),
    });
    await controller.start();

    transport.callbacks()?.onPartial?.({
      type: "transcript.partial",
      segment_id: 1,
      revision: 1,
      text: "I can",
    });
    transport.callbacks()?.onPartial?.({
      type: "transcript.partial",
      segment_id: 1,
      revision: 2,
      text: "I can't",
    });
    transport.callbacks()?.onCompleted?.({
      type: "session.completed",
      text: "I can't.",
      reason: "provider_end",
    });

    expect(onPartial).toHaveBeenNthCalledWith(1, "I can");
    expect(onPartial).toHaveBeenNthCalledWith(2, "I can't");
    expect(onDone).toHaveBeenCalledWith("I can't.");
  });

  it("finishes input on stop and cleans up the audio graph", async () => {
    const transport = createFakeCaptionClient();
    const graph = createAudioGraph();
    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createCaptionClient: transport.createCaptionClient,
      createAudioGraph: vi.fn(async () => ({ sampleRate: 48000, ...graph })),
      onStatus: vi.fn(),
      onPartial: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });
    await controller.start();

    await controller.stop();

    expect(transport.client.finishInput).toHaveBeenCalledTimes(1);
    expect(graph.cleanup).toHaveBeenCalledTimes(1);
    expect(transport.client.disconnect).toHaveBeenCalled();
  });

  it("streams binary PCM chunks only while listening", async () => {
    const transport = createFakeCaptionClient();
    const graph = createAudioGraph();
    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createCaptionClient: transport.createCaptionClient,
      createAudioGraph: vi.fn(async () => ({ sampleRate: 16000, ...graph })),
      onStatus: vi.fn(),
      onPartial: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });
    await controller.start();

    graph.chunkHandler?.(new Float32Array([0, 1]), 16000);
    controller.pause();
    graph.chunkHandler?.(new Float32Array([1, 0]), 16000);
    controller.resume();
    graph.chunkHandler?.(new Float32Array([1, 0]), 16000);

    expect(transport.client.sendAudio).toHaveBeenCalledTimes(2);
    expect(transport.client.sendAudio.mock.calls[0][0]).toBeInstanceOf(
      ArrayBuffer,
    );
  });

  it("uses captured media streams without rerouting element playback", async () => {
    const transport = createFakeCaptionClient();
    const graph = createFakeAudioContext();
    const captureStream = vi.fn(() => ({ getAudioTracks: () => [{}] }));
    const controller = new PodcastRealtimeCaptionController({
      audio: { captureStream } as unknown as HTMLAudioElement,
      createCaptionClient: transport.createCaptionClient,
      onStatus: vi.fn(),
      onPartial: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });

    await controller.start();
    await controller.stop();

    expect(captureStream).toHaveBeenCalled();
    expect(graph.contexts[0].createScriptProcessor).toHaveBeenCalledWith(
      2048,
      1,
      1,
    );
    expect(graph.createMediaStreamSource).toHaveBeenCalled();
    expect(graph.createMediaElementSource).not.toHaveBeenCalled();
    expect(graph.contexts[0].close).toHaveBeenCalled();
  });

  it("keeps fallback media-element playback output connected after stop", async () => {
    const graph = createFakeAudioContext();
    const audio = {} as HTMLAudioElement;

    for (let run = 0; run < 2; run += 1) {
      const transport = createFakeCaptionClient();
      const controller = new PodcastRealtimeCaptionController({
        audio,
        createCaptionClient: transport.createCaptionClient,
        onStatus: vi.fn(),
        onPartial: vi.fn(),
        onDone: vi.fn(),
        onError: vi.fn(),
      });
      await controller.start();
      await controller.stop();
    }

    expect(graph.createMediaElementSource).toHaveBeenCalledTimes(1);
    expect(graph.mediaElementSource.connect).toHaveBeenCalledWith(
      graph.destination,
    );
    expect(graph.mediaElementSource.disconnect).not.toHaveBeenCalledWith(
      graph.destination,
    );
    expect(graph.contexts[0].close).not.toHaveBeenCalled();
  });
});
