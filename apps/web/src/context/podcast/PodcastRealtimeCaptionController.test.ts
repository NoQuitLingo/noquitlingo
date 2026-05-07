import { afterEach, describe, expect, it, vi } from "vitest";

import { PodcastRealtimeCaptionController } from "./PodcastRealtimeCaptionController";

function createFakeWebSocket() {
  const socket = {
    readyState: 0,
    sent: [] as string[],
    onopen: null as null | (() => void),
    onmessage: null as null | ((event: { data: string }) => void),
    onerror: null as null | (() => void),
    onclose: null as null | (() => void),
    send: vi.fn((payload: string) => socket.sent.push(payload)),
    close: vi.fn(),
  };
  return socket;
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
    AudioContextCtor,
    contexts,
    destination,
    mediaElementSource,
    mediaStreamSource,
    processor,
    silentGain,
    createMediaElementSource,
    createMediaStreamSource,
  };
}

describe("PodcastRealtimeCaptionController", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens a session and sends session update plus prime commit", async () => {
    const socket = createFakeWebSocket();
    const statuses: string[] = [];

    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createWebSocket: () => socket as unknown as WebSocket,
      createAudioGraph: vi.fn(async () => ({
        sampleRate: 48000,
        cleanup: vi.fn(),
        setAudioChunkHandler: vi.fn(),
      })),
      onStatus: (status) => statuses.push(status),
      onDelta: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });

    const startPromise = controller.start();
    socket.readyState = 1;
    socket.onopen?.();
    await startPromise;

    expect(statuses).toContain("connecting");
    expect(statuses).toContain("listening");
    expect(socket.sent[0]).toContain("session.update");
    expect(socket.sent[1]).toContain("input_audio_buffer.commit");
  });

  it("reports delta and done events", async () => {
    const socket = createFakeWebSocket();
    const onDelta = vi.fn();
    const onDone = vi.fn();

    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createWebSocket: () => socket as unknown as WebSocket,
      createAudioGraph: vi.fn(async () => ({
        sampleRate: 48000,
        cleanup: vi.fn(),
        setAudioChunkHandler: vi.fn(),
      })),
      onStatus: vi.fn(),
      onDelta,
      onDone,
      onError: vi.fn(),
    });

    const startPromise = controller.start();
    socket.readyState = 1;
    socket.onopen?.();
    await startPromise;

    socket.onmessage?.({
      data: JSON.stringify({ type: "transcription.delta", delta: "hello" }),
    });
    socket.onmessage?.({
      data: JSON.stringify({ type: "transcription.done", text: "hello world" }),
    });

    expect(onDelta).toHaveBeenCalledWith("hello");
    expect(onDone).toHaveBeenCalledWith("hello world");
  });

  it("sends final commit on stop and cleans up audio graph", async () => {
    const socket = createFakeWebSocket();
    const cleanup = vi.fn();

    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createWebSocket: () => socket as unknown as WebSocket,
      createAudioGraph: vi.fn(async () => ({
        sampleRate: 48000,
        cleanup,
        setAudioChunkHandler: vi.fn(),
      })),
      onStatus: vi.fn(),
      onDelta: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });

    const startPromise = controller.start();
    socket.readyState = 1;
    socket.onopen?.();
    await startPromise;

    await controller.stop();

    expect(socket.send).toHaveBeenCalledWith(
      JSON.stringify({ type: "input_audio_buffer.commit", final: true }),
    );
    expect(cleanup).toHaveBeenCalled();
  });

  it("streams audio chunks only while listening", async () => {
    const socket = createFakeWebSocket();
    const audioGraph = {
      chunkHandler: null as
        | ((chunk: Float32Array, sampleRate: number) => void)
        | null,
    };

    const controller = new PodcastRealtimeCaptionController({
      audio: {} as HTMLAudioElement,
      createWebSocket: () => socket as unknown as WebSocket,
      createAudioGraph: vi.fn(async () => ({
        sampleRate: 16000,
        cleanup: vi.fn(),
        setAudioChunkHandler: vi.fn((handler) => {
          audioGraph.chunkHandler = handler;
        }),
      })),
      onStatus: vi.fn(),
      onDelta: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });

    const startPromise = controller.start();
    socket.readyState = 1;
    socket.onopen?.();
    await startPromise;

    audioGraph.chunkHandler?.(new Float32Array([0, 1]), 16000);
    controller.pause();
    audioGraph.chunkHandler?.(new Float32Array([1, 0]), 16000);
    controller.resume();
    audioGraph.chunkHandler?.(new Float32Array([1, 0]), 16000);

    const appendEvents = socket.sent.filter((payload) =>
      payload.includes("input_audio_buffer.append"),
    );
    expect(appendEvents).toHaveLength(2);
  });

  it("uses captured media streams without rerouting element playback", async () => {
    const socket = createFakeWebSocket();
    const graph = createFakeAudioContext();
    const captureStream = vi.fn(() => ({
      getAudioTracks: () => [{}],
    }));
    const audio = {
      captureStream,
    } as unknown as HTMLAudioElement;

    const controller = new PodcastRealtimeCaptionController({
      audio,
      createWebSocket: () => socket as unknown as WebSocket,
      onStatus: vi.fn(),
      onDelta: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    });

    const startPromise = controller.start();
    socket.readyState = 1;
    socket.onopen?.();
    await startPromise;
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
      const socket = createFakeWebSocket();
      const controller = new PodcastRealtimeCaptionController({
        audio,
        createWebSocket: () => socket as unknown as WebSocket,
        onStatus: vi.fn(),
        onDelta: vi.fn(),
        onDone: vi.fn(),
        onError: vi.fn(),
      });

      const startPromise = controller.start();
      socket.readyState = 1;
      socket.onopen?.();
      await startPromise;
      await controller.stop();
    }

    expect(graph.createMediaElementSource).toHaveBeenCalledTimes(1);
    expect(graph.mediaElementSource.connect).toHaveBeenCalledWith(
      graph.destination,
    );
    expect(graph.mediaElementSource.disconnect).toHaveBeenCalledWith(
      graph.processor,
    );
    expect(graph.mediaElementSource.disconnect).not.toHaveBeenCalledWith(
      graph.destination,
    );
    expect(graph.contexts[0].close).not.toHaveBeenCalled();
  });
});
