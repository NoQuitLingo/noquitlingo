import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  files: [] as any[],
  listeners: new Map<string, (event: any) => void>(),
  playlist: {
    trackCount: 0,
    add: vi.fn(function (this: { trackCount: number }) {
      this.trackCount += 1;
    }),
    play: vi.fn(),
    pause: vi.fn(),
    clear: vi.fn(function (this: { trackCount: number }) {
      this.trackCount = 0;
    }),
    destroy: vi.fn(),
    addListener: vi.fn((event: string, listener: (value: any) => void) => {
      harness.listeners.set(event, listener);
      return { remove: vi.fn() };
    }),
  },
  setAudioModeAsync: vi.fn(async () => undefined),
}));

vi.mock("@noquitlingo/api", () => ({
  createPcmS16leWavHeader: vi.fn(() => new Uint8Array(44)),
}));

vi.mock("expo-audio", () => ({
  createAudioPlaylist: vi.fn(() => harness.playlist),
  setAudioModeAsync: harness.setAudioModeAsync,
}));

vi.mock("expo-file-system", () => ({
  FileMode: { WriteOnly: "w" },
  Paths: { cache: "file:///cache" },
  File: class {
    uri: string;
    exists = true;
    writes: Uint8Array[] = [];
    delete = vi.fn(() => {
      this.exists = false;
    });
    create = vi.fn();
    close = vi.fn();

    constructor(_directory: string, name: string) {
      this.uri = `file:///cache/${name}`;
      harness.files.push(this);
    }

    open = vi.fn(() => ({
      writeBytes: (bytes: Uint8Array) => this.writes.push(bytes),
      close: this.close,
    }));
  },
}));

import { MobilePcmStreamPlayer } from "./MobilePcmStreamPlayer";

describe("MobilePcmStreamPlayer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    harness.files = [];
    harness.listeners.clear();
    harness.playlist.trackCount = 0;
  });

  it("ignores a late playing status after an interrupted reply was cleared", async () => {
    const onPlaybackChange = vi.fn();
    const player = new MobilePcmStreamPlayer({
      segmentDurationMs: 1,
      onPlaybackChange,
    });
    await player.prepare();
    player.enqueue(new Uint8Array(96).buffer);
    expect(onPlaybackChange).toHaveBeenLastCalledWith(true);
    player.stop();
    harness.listeners.get("playlistStatusUpdate")?.({
      trackCount: 1,
      currentIndex: 0,
      playing: true,
    });
    expect(onPlaybackChange).toHaveBeenLastCalledWith(false);
    await player.close();
  });

  it("starts continuous PCM without waiting for the turn-based lead or a finish marker", async () => {
    const player = new MobilePcmStreamPlayer({
      segmentDurationMs: 600,
      startupBufferMs: 1200,
    });
    await player.prepare();
    const speech = new Int16Array((24_000 * 160) / 1000).fill(1).buffer;
    player.enqueue(speech, true);
    expect(harness.playlist.play).not.toHaveBeenCalled();
    player.enqueue(speech, true);
    expect(harness.playlist.play).toHaveBeenCalledTimes(1);
    await player.close();
  });

  it("queues canonical WAV segments and restarts an ended native playlist", async () => {
    const player = new MobilePcmStreamPlayer({
      duplex: true,
      segmentDurationMs: 1,
    });
    await player.prepare();
    expect(harness.setAudioModeAsync).toHaveBeenCalledWith(
      expect.objectContaining({ allowsRecording: true }),
    );

    player.enqueue(new Uint8Array(96).buffer);
    expect(harness.playlist.add).toHaveBeenCalledWith({
      uri: harness.files[0].uri,
    });
    expect(harness.playlist.add).toHaveBeenCalledTimes(1);
    expect(harness.playlist.play).toHaveBeenCalledTimes(1);
    expect(
      harness.files[0].writes.map((part: Uint8Array) => part.byteLength),
    ).toEqual([44, 96]);

    harness.listeners.get("playlistStatusUpdate")?.({
      currentIndex: 0,
      didJustFinish: true,
      playing: false,
    });
    player.enqueue(new Uint8Array(96).buffer);

    expect(harness.playlist.clear).toHaveBeenCalledTimes(1);
    expect(harness.playlist.add).toHaveBeenCalledTimes(2);
    expect(harness.playlist.play).toHaveBeenCalledTimes(2);
    player.close();
    expect(harness.playlist.destroy).toHaveBeenCalledTimes(1);
  });
});
