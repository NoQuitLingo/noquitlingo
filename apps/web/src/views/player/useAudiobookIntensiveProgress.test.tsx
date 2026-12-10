// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import type { LocalAudiobookProgressRecord } from "@lumoralingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { useAudiobookIntensiveProgress } from "./useAudiobookIntensiveProgress";

const mocks = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  load: vi.fn(),
  persist: vi.fn(),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
}));
vi.mock("../../utils/audiobookProgressPersistence", () => ({
  loadAudiobookProgress: mocks.load,
  persistAudiobookProgress: mocks.persist,
  resolveAudiobookProgressConflict: vi.fn(),
}));

const bookmark: LocalAudiobookProgressRecord = {
  schema: 1,
  ownerScope: "account-a",
  bookId: "rss-story",
  origin: "remote",
  trackIndex: 2,
  trackId: "chapter-three",
  mediaRevision: "revision-2",
  positionSeconds: 69,
  durationSeconds: 120,
  isFinished: false,
  lastMode: "listen",
  updatedAt: "2026-09-29T00:00:00Z",
  localSequence: 1,
  localUpdatedAt: 1,
  pending: null,
  conflict: null,
};

function mediaFixture() {
  const audio = document.createElement("audio");
  audio.src = "https://media.test/chapter.mp3";
  vi.spyOn(audio, "duration", "get").mockReturnValue(120);
  vi.spyOn(audio, "readyState", "get").mockReturnValue(1);
  const options: Parameters<typeof useAudiobookIntensiveProgress>[0] = {
    bookId: bookmark.bookId,
    origin: bookmark.origin,
    trackIndex: bookmark.trackIndex,
    trackId: bookmark.trackId,
    mediaRevision: bookmark.mediaRevision,
    fallbackPosition: 17,
    audioUrl: audio.src,
    audioRef: { current: audio },
    duration: 120,
    loading: false,
    seekTo: vi.fn(),
    takeTransportIntent: { current: null },
  };
  return { audio, options };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  mocks.cache.setScope("account-a");
  authService.setSessionScope("account-a");
  mocks.load.mockResolvedValue(bookmark);
  mocks.persist.mockResolvedValue(bookmark);
});
afterEach(() => {
  cleanup();
  mocks.cache.dispose();
  authService.setSessionScope(null);
});

it("waits for the chapter bookmark even when the media and an older fallback are ready", async () => {
  const pending = Promise.withResolvers<LocalAudiobookProgressRecord>();
  mocks.load.mockReturnValueOnce(pending.promise);
  const { options } = mediaFixture();
  const view = renderHook(useAudiobookIntensiveProgress, {
    initialProps: options,
  });
  expect(options.seekTo).not.toHaveBeenCalled();
  await act(async () => pending.resolve(bookmark));
  expect(options.seekTo).toHaveBeenCalledExactlyOnceWith(69);
  view.rerender({ ...options, fallbackPosition: 82 });
  expect(options.seekTo).toHaveBeenCalledOnce();
  view.unmount();
  expect(mocks.persist).not.toHaveBeenCalled();
});

it("honors an explicit transport action before the read and checkpoints the live cursor on pause and exit", async () => {
  const pending = Promise.withResolvers<LocalAudiobookProgressRecord>();
  const pauseAck = Promise.withResolvers<LocalAudiobookProgressRecord>();
  mocks.load.mockReturnValueOnce(pending.promise);
  mocks.persist.mockReturnValueOnce(pauseAck.promise);
  const { audio, options } = mediaFixture();
  const view = renderHook(useAudiobookIntensiveProgress, {
    initialProps: options,
  });
  act(() => {
    options.takeTransportIntent.current?.("play");
    audio.currentTime = 32;
    audio.dispatchEvent(new Event("pause"));
  });
  await act(async () => pending.resolve(bookmark));
  expect(options.seekTo).not.toHaveBeenCalled();
  // The element has advanced since the last React update. Leaving the player
  // does not wait for its previous server acknowledgement.
  audio.currentTime = 47;
  view.unmount();
  expect(
    mocks.persist.mock.calls.map(([entry]) => entry.snapshot.positionSeconds),
  ).toEqual([32, 47]);
  expect(mocks.persist).toHaveBeenLastCalledWith({
    ownerScope: "account-a",
    snapshot: {
      bookId: "rss-story",
      origin: "remote",
      trackIndex: 2,
      trackId: "chapter-three",
      mediaRevision: "revision-2",
      positionSeconds: 47,
      durationSeconds: 120,
      isFinished: false,
      lastMode: "intensive",
    },
  });
  await act(async () => pauseAck.resolve(bookmark));
});

it("retires the old cursor on an account epoch change instead of seeking or saving it", async () => {
  const oldBookmark = Promise.withResolvers<LocalAudiobookProgressRecord>();
  mocks.load.mockReturnValueOnce(oldBookmark.promise);
  const { audio, options } = mediaFixture();
  const view = renderHook(useAudiobookIntensiveProgress, {
    initialProps: options,
  });
  options.takeTransportIntent.current?.("play");
  audio.currentTime = 34;
  act(() => {
    mocks.cache.setScope(null);
    authService.setSessionScope(null);
  });
  await act(async () => oldBookmark.resolve(bookmark));
  view.unmount();
  expect(options.seekTo).not.toHaveBeenCalled();
  expect(mocks.persist).not.toHaveBeenCalled();
});
