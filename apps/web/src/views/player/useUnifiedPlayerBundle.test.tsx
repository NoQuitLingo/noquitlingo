// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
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

  it("reveals podcast content before resume reconciliation completes", async () => {
    let resolvePosition:
      | ((value: { position: number; isFinished: boolean }) => void)
      | undefined;
    mocks.getContentPlayerBundle.mockResolvedValueOnce({
      id: "7",
      source_type: "podcast",
      audio_url: "https://example.test/audio.mp3",
      metadata: { episode_id: 7, position_seconds: 12 },
      blocks: [],
    });
    mocks.getLatestPosition.mockReturnValueOnce(
      new Promise((resolve) => {
        resolvePosition = resolve;
      }),
    );
    mocks.resolvePodcastAudioSource.mockResolvedValueOnce({
      audioUrl: "https://example.test/audio.mp3",
      source: "remote",
    });

    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "podcast",
        contentId: "7",
        audiobookTrackIndex: 0,
      }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.bundle?.metadata?.position_seconds).toBe(12);

    resolvePosition?.({ position: 30, isFinished: false });
    await waitFor(() =>
      expect(result.current.bundle?.metadata?.position_seconds).toBe(30),
    );
  });

  it("reveals podcast content while the local audio source is still resolving", async () => {
    let resolveAudioSource:
      | ((value: { audioUrl: string; source: "desktop-file" }) => void)
      | undefined;
    mocks.getContentPlayerBundle.mockResolvedValueOnce({
      id: "7",
      source_type: "podcast",
      title: "Ready transcript",
      audio_url: "https://example.test/audio.mp3",
      metadata: { episode_id: 7 },
      blocks: [],
    });
    mocks.getLatestPosition.mockResolvedValueOnce({
      position: 0,
      isFinished: false,
    });
    mocks.resolvePodcastAudioSource.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveAudioSource = resolve;
      }),
    );

    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "podcast",
        contentId: "7",
        audiobookTrackIndex: 0,
      }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.bundle?.title).toBe("Ready transcript");
    expect(result.current.audioSourcePending).toBe(true);
    expect(result.current.audioUrl).toBe("");

    await act(async () => {
      resolveAudioSource?.({
        audioUrl: "lumoralingo-media://local-audio/token/audio.mp3",
        source: "desktop-file",
      });
    });

    await waitFor(() => expect(result.current.audioSourcePending).toBe(false));
    expect(result.current.audioUrl).toBe(
      "lumoralingo-media://local-audio/token/audio.mp3",
    );
  });

  it("starts local audiobook playback before remote progress resolves", async () => {
    let resolveProgress:
      | ((value: { track_index: number; position_seconds: number }) => void)
      | undefined;
    mocks.getContentPlayerBundle.mockResolvedValueOnce({
      id: "audiobook:The Corroding:3",
      source_type: "audiobook",
      title: "Local audiobook",
      audio_url:
        "http://127.0.0.1:8000/api/content/audiobook/The%20Corroding/audio?track=3",
      metadata: { book_id: "The Corroding", track_index: 3 },
      blocks: [],
    });
    mocks.getAudiobookProgress.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveProgress = resolve;
      }),
    );

    const { result } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "audiobook",
        contentId: "The Corroding",
        audiobookTrackIndex: 3,
        audiobookOrigin: "local",
      }),
    );

    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(mocks.getContentPlayerBundle).toHaveBeenCalledWith(
      "audiobook",
      "The Corroding",
      expect.any(URLSearchParams),
      expect.objectContaining({ audiobookOrigin: "local" }),
    );
    expect(mocks.getAudiobookProgress).toHaveBeenCalledWith(
      "The Corroding",
      "local",
    );
    expect(result.current.bundle?.title).toBe("Local audiobook");
    expect(result.current.audioUrl).toBe(
      "http://127.0.0.1:8000/api/content/audiobook/The%20Corroding/audio?track=3",
    );
    expect(result.current.bundle?.metadata?.current_position).toBeUndefined();

    await act(async () => {
      resolveProgress?.({ track_index: 3, position_seconds: 91 });
    });

    await waitFor(() =>
      expect(result.current.bundle?.metadata?.current_position).toBe(91),
    );
  });

  it("aborts the bundle request when the loading effect is disposed", async () => {
    let requestOptions: RequestInit | undefined;
    mocks.getContentPlayerBundle.mockImplementation(
      (
        _sourceType: string,
        _contentId: string,
        _params: URLSearchParams,
        options?: RequestInit,
      ) => {
        requestOptions = options;
        return new Promise(() => undefined);
      },
    );

    const { unmount } = renderHook(() =>
      useUnifiedPlayerBundle({
        sourceType: "podcast",
        contentId: "7",
        audiobookTrackIndex: 0,
      }),
    );

    await waitFor(() => expect(requestOptions).toBeDefined());
    expect(requestOptions?.signal?.aborted).toBe(false);

    unmount();

    expect(requestOptions?.signal?.aborted).toBe(true);
  });
});
