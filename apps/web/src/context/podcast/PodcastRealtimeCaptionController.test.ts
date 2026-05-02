import { describe, expect, it, vi } from "vitest";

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

describe("PodcastRealtimeCaptionController", () => {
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
});
