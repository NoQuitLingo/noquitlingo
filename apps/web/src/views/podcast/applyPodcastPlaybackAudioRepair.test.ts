import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  registerDesktopRepairedAudio: vi.fn(async () => undefined),
  getLatestPosition: vi.fn(async () => ({
    position: 0,
    isFinished: false,
  })),
  savePositionLocal: vi.fn(async () => undefined),
  syncPosition: vi.fn(async () => undefined),
  clearStoredSubtitleOffset: vi.fn(),
}));

vi.mock("../../utils/desktopAudioLibrary", () => ({
  registerDesktopRepairedAudio: mocks.registerDesktopRepairedAudio,
}));

vi.mock("../../utils/localProgress", () => ({
  getLatestPosition: mocks.getLatestPosition,
  savePositionLocal: mocks.savePositionLocal,
}));

vi.mock("../../api/podcast", () => ({
  syncPosition: mocks.syncPosition,
}));

vi.mock("../player/useSubtitleOffset", () => ({
  clearStoredSubtitleOffset: mocks.clearStoredSubtitleOffset,
}));

import {
  applyPodcastPlaybackAudioRepair,
  mapPlaybackPositionAfterRepair,
  type PodcastPlaybackAudioRepair,
} from "./applyPodcastPlaybackAudioRepair";

const repair: PodcastPlaybackAudioRepair = {
  sourcePath: "D:/podcasts/42_episode.mp3",
  repairedPath: "D:/podcasts/42_episode.noquitlingo-repaired.mp3",
  sourceDurationSeconds: 7007.503673,
  repairedDurationSeconds: 6997.315938,
  reason: "duration_mismatch",
  sourceSizeBytes: 83_968_732,
  repairedSizeBytes: 111_957_000,
};

describe("applyPodcastPlaybackAudioRepair", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.registerDesktopRepairedAudio.mockResolvedValue(undefined);
    mocks.getLatestPosition.mockResolvedValue({
      position: 0,
      isFinished: false,
    });
    mocks.savePositionLocal.mockResolvedValue(undefined);
    mocks.syncPosition.mockResolvedValue(undefined);
  });

  it("maps an old player position onto the repaired media timeline", () => {
    expect(mapPlaybackPositionAfterRepair(5362, repair)).toBeCloseTo(
      5354.205,
      3,
    );
  });

  it("switches the playback asset, migrates progress, and clears stale offset", async () => {
    mocks.getLatestPosition.mockResolvedValue({
      position: 5362,
      isFinished: true,
    });

    await applyPodcastPlaybackAudioRepair({ episodeId: 42, repair });

    const mappedPosition = mapPlaybackPositionAfterRepair(5362, repair);
    expect(mocks.registerDesktopRepairedAudio).toHaveBeenCalledWith(42, repair);
    expect(mocks.savePositionLocal).toHaveBeenCalledWith(
      42,
      mappedPosition,
      1,
      true,
    );
    expect(mocks.syncPosition).toHaveBeenCalledWith(42, {
      position: mappedPosition,
      duration: repair.repairedDurationSeconds,
      isFinished: true,
      playbackRate: 1,
    });
    expect(mocks.clearStoredSubtitleOffset).toHaveBeenCalledWith(
      "podcast",
      "42",
    );
  });

  it("keeps a successful asset switch when progress migration fails", async () => {
    mocks.getLatestPosition.mockRejectedValueOnce(new Error("offline"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);

    await expect(
      applyPodcastPlaybackAudioRepair({ episodeId: 42, repair }),
    ).resolves.toBeUndefined();

    expect(mocks.registerDesktopRepairedAudio).toHaveBeenCalledWith(42, repair);
    expect(mocks.clearStoredSubtitleOffset).toHaveBeenCalledWith(
      "podcast",
      "42",
    );
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
