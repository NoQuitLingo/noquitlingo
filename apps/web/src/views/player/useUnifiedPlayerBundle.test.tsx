// @vitest-environment jsdom

import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getAudiobookProgress: vi.fn(),
  getContentPlayerBundle: vi.fn(),
  getLatestPosition: vi.fn(),
  resolvePodcastAudioSource: vi.fn(),
}));

vi.mock("../../api/audiobook", () => ({
  getAudiobookProgress: mocks.getAudiobookProgress,
}));

vi.mock("../../api/contentPlayer", () => ({
  getContentPlayerBundle: mocks.getContentPlayerBundle,
}));

vi.mock("../../utils/localProgress", () => ({
  getLatestPosition: mocks.getLatestPosition,
}));

vi.mock("./podcastAudioSource", () => ({
  resolvePodcastAudioSource: mocks.resolvePodcastAudioSource,
}));

import { useUnifiedPlayerBundle } from "./useUnifiedPlayerBundle";

describe("useUnifiedPlayerBundle", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("loads podcast resume position through the Local-Only sidecar contract", async () => {
    mocks.getContentPlayerBundle.mockResolvedValueOnce({
      id: "7",
      source_type: "podcast",
      audio_url: "https://example.test/audio.mp3",
      metadata: { episode_id: 7 },
      blocks: [],
    });
    mocks.getLatestPosition.mockResolvedValueOnce({
      position: 88,
      isFinished: false,
    });
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: "https://example.test/audio.mp3",
      source: "remote",
    });

    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "podcast",
        contentId: "7",
        audiobookTrackIndex: 0,
        desktopLocal: true,
      }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(mocks.getLatestPosition).toHaveBeenCalledWith(7, {
      desktopLocal: true,
    });
    expect(result.current.bundle?.metadata?.position_seconds).toBe(88);
  });
});
