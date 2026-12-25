import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  canEncodeAudio: vi.fn(),
  canRead: vi.fn(),
  conversionInit: vi.fn(),
  dispose: vi.fn(),
  execute: vi.fn(),
  formatOptions: null as unknown,
  getPrimaryAudioTrack: vi.fn(),
  inputCount: 0,
  inputOptions: null as unknown,
  outputOptions: null as unknown,
  registerAacEncoder: vi.fn(),
  sourceOptions: null as unknown,
  targetBuffer: new Uint8Array([1, 2, 3, 4]).buffer as ArrayBuffer | null,
}));

vi.mock("mediabunny", () => {
  class BufferTarget {
    buffer = mocks.targetBuffer;
  }

  class Input {
    constructor(options: unknown) {
      mocks.inputCount += 1;
      mocks.inputOptions = options;
    }

    canRead() {
      return mocks.canRead();
    }

    getPrimaryAudioTrack() {
      return mocks.getPrimaryAudioTrack();
    }

    dispose() {
      mocks.dispose();
    }
  }

  class Mp4OutputFormat {
    constructor(options: unknown) {
      mocks.formatOptions = options;
    }
  }

  class Output {
    constructor(options: unknown) {
      mocks.outputOptions = options;
    }
  }

  class UrlSource {
    constructor(_url: string, options: unknown) {
      mocks.sourceOptions = options;
    }
  }

  return {
    ALL_FORMATS: Symbol("all-formats"),
    BufferTarget,
    Conversion: { init: mocks.conversionInit },
    Input,
    Mp4OutputFormat,
    Output,
    UrlSource,
    canEncodeAudio: mocks.canEncodeAudio,
  };
});

vi.mock("@mediabunny/aac-encoder", () => ({
  registerAacEncoder: mocks.registerAacEncoder,
}));

async function loadAudioModule() {
  return import("./podcastClipAudio");
}

describe("podcastClipAudio", () => {
  beforeEach(() => {
    vi.resetModules();
    mocks.canEncodeAudio.mockReset().mockResolvedValue(true);
    mocks.canRead.mockReset().mockResolvedValue(true);
    mocks.dispose.mockReset();
    mocks.execute.mockReset().mockResolvedValue(undefined);
    mocks.formatOptions = null;
    mocks.getPrimaryAudioTrack.mockReset().mockResolvedValue({});
    mocks.inputCount = 0;
    mocks.inputOptions = null;
    mocks.outputOptions = null;
    mocks.registerAacEncoder.mockReset();
    mocks.sourceOptions = null;
    mocks.targetBuffer = new Uint8Array([1, 2, 3, 4]).buffer;
    mocks.conversionInit.mockReset().mockImplementation(async () => ({
      discardedTracks: [],
      execute: mocks.execute,
      isValid: true,
    }));
  });

  it("always transcodes to the canonical mono 32 kHz AAC M4A profile", async () => {
    const audio = await loadAudioModule();

    const blob = await audio.cutPodcastClip({
      audioUrl: "noquitlingo-media://podcasts/episode.mp3",
      startSeconds: 10,
      endSeconds: 18,
    });

    expect(audio.PODCAST_CLIP_UPLOAD_MIME_TYPE).toBe("audio/mp4");
    expect(audio.PODCAST_CLIP_UPLOAD_EXTENSION).toBe("m4a");
    expect(blob.type).toBe("audio/mp4");
    expect(blob.size).toBe(4);
    expect(mocks.canEncodeAudio).toHaveBeenCalledWith("aac", {
      bitrate: 64_000,
      numberOfChannels: 1,
      sampleRate: 32_000,
    });
    expect(mocks.registerAacEncoder).not.toHaveBeenCalled();
    expect(mocks.formatOptions).toEqual({ fastStart: "in-memory" });
    expect(mocks.conversionInit).toHaveBeenCalledWith(
      expect.objectContaining({
        audio: {
          bitrate: 64_000,
          codec: "aac",
          forceTranscode: true,
          numberOfChannels: 1,
          sampleRate: 32_000,
        },
        showWarnings: false,
        tags: {},
        tracks: "primary",
        trim: { start: 10, end: 18 },
        video: { discard: true },
      }),
    );
    expect(mocks.execute).toHaveBeenCalledOnce();
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });

  it("reuses one open source across a chronological Clip batch", async () => {
    const audio = await loadAudioModule();
    const cutter = await audio.createPodcastClipCutter(
      "noquitlingo-media://podcasts/episode.mp3",
    );

    await cutter.cut({ startSeconds: 10, endSeconds: 18 });
    await cutter.cut({ startSeconds: 20, endSeconds: 28 });

    expect(mocks.inputCount).toBe(1);
    expect(mocks.canRead).toHaveBeenCalledOnce();
    expect(mocks.conversionInit).toHaveBeenCalledTimes(2);
    expect(mocks.dispose).not.toHaveBeenCalled();

    cutter.dispose();
    cutter.dispose();
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });

  it("loads the bundled encoder when the exact native profile is unavailable", async () => {
    mocks.canEncodeAudio
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const audio = await loadAudioModule();

    await audio.cutPodcastClip({
      audioUrl: "blob:downloaded-podcast",
      startSeconds: 0,
      endSeconds: 5,
    });

    expect(mocks.registerAacEncoder).toHaveBeenCalledOnce();
    expect(mocks.canEncodeAudio).toHaveBeenCalledTimes(2);
    expect(mocks.execute).toHaveBeenCalledOnce();
  });

  it("reports bundled encoder startup failures without falling back to MKV", async () => {
    mocks.canEncodeAudio.mockResolvedValue(false);
    mocks.registerAacEncoder.mockImplementation(() => {
      throw new Error("Worker construction failed");
    });
    const audio = await loadAudioModule();

    await expect(
      audio.cutPodcastClip({
        audioUrl: "blob:downloaded-podcast",
        startSeconds: 0,
        endSeconds: 5,
      }),
    ).rejects.toMatchObject({ code: "encoder_init_failed" });

    expect(mocks.conversionInit).not.toHaveBeenCalled();
    expect(mocks.dispose).not.toHaveBeenCalled();
  });

  it("reports an unreadable local source and always disposes the input", async () => {
    mocks.canRead.mockResolvedValue(false);
    const audio = await loadAudioModule();

    await expect(
      audio.cutPodcastClip({
        audioUrl: "noquitlingo-media://podcasts/moved.mp3",
        startSeconds: 0,
        endSeconds: 5,
      }),
    ).rejects.toMatchObject({ code: "source_unreadable" });

    expect(mocks.conversionInit).not.toHaveBeenCalled();
    expect(mocks.dispose).toHaveBeenCalledOnce();
  });

  it("classifies a bundled AAC worker initialization error", async () => {
    mocks.execute.mockRejectedValue(
      new Error("Failed to initialize AAC encoder."),
    );
    const audio = await loadAudioModule();

    await expect(
      audio.cutPodcastClip({
        audioUrl: "blob:downloaded-podcast",
        startSeconds: 0,
        endSeconds: 5,
      }),
    ).rejects.toMatchObject({ code: "encoder_init_failed" });

    expect(mocks.dispose).toHaveBeenCalledOnce();
  });
});
