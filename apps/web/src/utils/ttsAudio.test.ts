import { beforeEach, describe, expect, it, vi } from "vitest";

const { synthesizeMock } = vi.hoisted(() => ({
  synthesizeMock: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  speechSynthesisApi: { synthesize: synthesizeMock },
}));

import {
  playAuthenticatedTts,
  stopAndReleaseTts,
  TtsPlaybackSession,
} from "./ttsAudio";

class MockAudio {
  static instances: MockAudio[] = [];
  static nextPlayPromise: Promise<void> | null = null;

  src: string;
  playbackRate = 1;
  onended: (() => void) | null = null;
  onerror: (() => void) | null = null;
  pause = vi.fn();
  play = vi.fn(() => MockAudio.nextPlayPromise ?? Promise.resolve());

  constructor(src: string) {
    this.src = src;
    MockAudio.instances.push(this);
  }
}

describe("ttsAudio", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    MockAudio.instances = [];
    MockAudio.nextPlayPromise = null;

    Object.defineProperty(globalThis, "URL", {
      configurable: true,
      value: {
        createObjectURL: vi.fn(() => "blob:tts-audio"),
        revokeObjectURL: vi.fn(),
      },
    });

    Object.defineProperty(globalThis, "Audio", {
      configurable: true,
      value: MockAudio,
    });
  });

  it("fetches TTS with auth and plays returned audio blob", async () => {
    synthesizeMock.mockResolvedValue({
      ok: true,
      blob: async () => new Blob(["audio"]),
    });

    const handle = await playAuthenticatedTts("ecommerce");

    expect(synthesizeMock).toHaveBeenCalledWith(
      { text: "ecommerce" },
      { signal: undefined },
    );
    expect(handle.audio.play).toHaveBeenCalledTimes(1);
    expect(handle.objectUrl).toBe("blob:tts-audio");
  });

  it("propagates the shared stable API error without creating an object URL", async () => {
    synthesizeMock.mockRejectedValue(
      Object.assign(new Error("Worker capacity is exhausted"), {
        code: "capacity_exhausted",
        retryAfterSeconds: 7,
      }),
    );

    await expect(playAuthenticatedTts("blocked")).rejects.toThrow(
      "Worker capacity is exhausted",
    );

    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it("passes AbortSignal through the shared client", async () => {
    const controller = new AbortController();
    synthesizeMock.mockResolvedValue({
      blob: async () => new Blob(["audio"]),
    });

    const { requestAuthenticatedTtsAudio } = await import("./ttsAudio");
    await requestAuthenticatedTtsAudio("hello", {}, controller.signal);

    expect(synthesizeMock).toHaveBeenCalledWith(
      { text: "hello" },
      { signal: controller.signal },
    );
  });

  it("a playback session aborts an in-flight request on stop", async () => {
    let capturedSignal: AbortSignal | undefined;
    synthesizeMock.mockImplementation(
      (_request, options: { signal?: AbortSignal }) => {
        capturedSignal = options.signal;
        return new Promise(() => undefined);
      },
    );

    const session = new TtsPlaybackSession();
    void session.play("hello");
    await vi.waitFor(() => expect(capturedSignal).toBeDefined());

    session.stop();

    expect(capturedSignal?.aborted).toBe(true);
  });

  it("stop immediately releases audio while play is still pending", async () => {
    let resolvePlay!: () => void;
    MockAudio.nextPlayPromise = new Promise<void>((resolve) => {
      resolvePlay = resolve;
    });
    synthesizeMock.mockResolvedValue({
      blob: async () => new Blob(["audio"]),
    });
    const session = new TtsPlaybackSession();

    const playback = session.play("hello");
    await vi.waitFor(() => expect(MockAudio.instances).toHaveLength(1));
    const audio = MockAudio.instances[0];

    session.stop();

    expect(audio.pause).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:tts-audio");

    resolvePlay();
    await expect(playback).rejects.toMatchObject({ name: "AbortError" });
  });

  it("stops previous playback and revokes object url", () => {
    const previous = {
      audio: new MockAudio("blob:old"),
      objectUrl: "blob:old",
      release: vi.fn(() => {
        URL.revokeObjectURL("blob:old");
      }),
    } as unknown as NonNullable<Parameters<typeof stopAndReleaseTts>[0]>;

    stopAndReleaseTts(previous);

    expect(previous.audio.pause).toHaveBeenCalledTimes(1);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:old");
    expect(previous.release).toHaveBeenCalledTimes(1);
  });
});
