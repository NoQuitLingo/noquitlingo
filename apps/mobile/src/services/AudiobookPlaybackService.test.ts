import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { onlineManager } from "@tanstack/react-query";
import type { AudiobookBook } from "@noquitlingo/api";

const mocks = vi.hoisted(() => ({
  runtimeCurrent: true,
  platformOS: "android",
  startMedia3Audio: vi.fn(),
  getDownload: vi.fn(),
  coverRead: vi.fn(),
  coverSubscribe: vi.fn(
    (_listener: (change: { kind: "scope" }) => void) => () => {},
  ),
  getTrackMediaAccess: vi.fn(),
  reconcileNativeSnapshots: vi.fn(),
  setAudioModeAsync: vi.fn(),
  createAudioPlayer: vi.fn(),
  media3Listeners: null as Record<string, (...args: any[]) => void> | null,
  expoStatusListener: null as ((status: Record<string, any>) => void) | null,
}));

const expoPlayer = {
  addListener: vi.fn(
    (_event: string, listener: (status: Record<string, any>) => void) => {
      mocks.expoStatusListener = listener;
      return { remove: vi.fn() };
    },
  ),
  clearLockScreenControls: vi.fn(),
  isLoaded: true,
  pause: vi.fn(),
  play: vi.fn(),
  remove: vi.fn(),
  seekTo: vi.fn(async () => undefined),
  setActiveForLockScreen: vi.fn(),
  setPlaybackRate: vi.fn(),
  shouldCorrectPitch: false,
};

const media3Session = {
  ackPlaybackLedgerEvents: vi.fn(),
  appendQueue: vi.fn(),
  getPlaybackLedgerEventsSince: vi.fn(),
  getStats: vi.fn(),
  pause: vi.fn(),
  remove: vi.fn(async () => undefined),
  resume: vi.fn(),
  seek: vi.fn(),
  setPcmEnabled: vi.fn(),
  setPlaybackRate: vi.fn(),
  updateCurrentMetadata: vi.fn(),
};

vi.mock("react-native", () => ({
  Platform: {
    get OS() {
      return mocks.platformOS;
    },
  },
}));

vi.mock("expo-audio", () => ({
  createAudioPlayer: mocks.createAudioPlayer,
  setAudioModeAsync: mocks.setAudioModeAsync,
}));

vi.mock("../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://backend.test",
}));
vi.mock("../lib/mobileClientCache", () => {
  const admission = { scope: "account-a" };
  return {
    getMobileMediaCache: () => ({
      getAdmission: () => admission,
      subscribe: mocks.coverSubscribe,
      read: mocks.coverRead,
    }),
  };
});
vi.mock("../lib/mobileImageResource", () => ({
  createMobileImageResource: async () => ({ key: "private-cover" }),
}));
vi.mock("./AudiobookDownloadService", () => ({
  audiobookDownloadService: { get: mocks.getDownload },
}));

vi.mock("@noquitlingo/api", () => ({
  audiobookApi: { getTrackMediaAccess: mocks.getTrackMediaAccess },
  localStorageAdapter: {
    getItem: vi.fn(() => null),
    setItem: vi.fn(),
    removeItem: vi.fn(),
  },
  authService: {
    captureRuntimeGuard: () => () => mocks.runtimeCurrent,
    captureLocalAdmissionGuard: () => () => mocks.runtimeCurrent,
    getSessionScope: () => "verified-account-scope",
  },
}));

vi.mock("@noquitlingo/shared", () => ({
  notifyContentProgressChanged: vi.fn(),
}));

vi.mock("../lib/persistenceScope", () => ({
  getActiveMobilePersistenceScope: vi.fn(async () => ({
    scopeId: "account=a|backend=server",
  })),
}));

vi.mock("../features/podcast/media3Audio", () => ({
  isMedia3AudioAvailable: () => true,
  startMedia3Audio: mocks.startMedia3Audio,
}));

vi.mock("./AudiobookProgressService", () => ({
  audiobookProgressService: {
    reconcileNativeSnapshots: mocks.reconcileNativeSnapshots,
    stage: vi.fn(),
    sync: vi.fn(),
  },
}));

vi.mock("../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: vi.fn(),
}));

import { mobileAudioOwnership } from "./MobileAudioOwnership";
import {
  audiobookPlaybackService,
  type AudiobookPlaybackQueueItem,
} from "./AudiobookPlaybackService";

const queue: AudiobookPlaybackQueueItem[] = [
  {
    artist: "Author",
    artworkUrl: "file:///cover.jpg",
    bookId: "rss-book",
    bookTitle: "Book",
    durationSeconds: 30,
    endTimeSeconds: 40,
    mediaRevision: "media-a",
    origin: "remote",
    startTimeSeconds: 10,
    title: "Chapter A",
    trackId: "atrk-opaque-a",
    trackIndex: 7,
    uri: "file:///chapter-a.mp3",
  },
  {
    artist: "Author",
    artworkUrl: "file:///cover.jpg",
    bookId: "rss-book",
    bookTitle: "Book",
    durationSeconds: 45,
    mediaRevision: "media-b",
    origin: "remote",
    startTimeSeconds: 0,
    title: "Chapter B",
    trackId: "atrk-opaque-b",
    trackIndex: 3,
    uri: "file:///chapter-b.mp3",
  },
];

describe("AudiobookPlaybackService", () => {
  beforeEach(async () => {
    await mobileAudioOwnership.stopActive();
    await audiobookPlaybackService.stop();
    vi.clearAllMocks();
    mocks.runtimeCurrent = true;
    onlineManager.setOnline(true);
    mocks.getDownload.mockResolvedValue(null);
    mocks.getTrackMediaAccess.mockImplementation(async (_book, trackId) => ({
      audio_url: `https://publisher.test/audio/${trackId}`,
      source_revision: `media-${trackId}`,
    }));
    media3Session.appendQueue.mockResolvedValue({ appended: true });
    mocks.platformOS = "android";
    mocks.media3Listeners = null;
    mocks.expoStatusListener = null;
    mocks.createAudioPlayer.mockReturnValue(expoPlayer);
    mocks.reconcileNativeSnapshots.mockResolvedValue(0);
    mocks.startMedia3Audio.mockImplementation(async (_options, listeners) => {
      mocks.media3Listeners = listeners;
      return media3Session;
    });
  });

  afterEach(async () => {
    onlineManager.setOnline(true);
    await audiobookPlaybackService.stop();
  });

  const longBook: AudiobookBook = {
    id: "rss-long",
    title: "Long Book",
    source_kind: "rss",
    chapters: Array.from({ length: 15 }, (_, index) => ({
      track_id: `stable-${index}`,
      track_index: index,
      display_order: index,
      title: `Chapter ${index + 1}`,
      duration_seconds: 30,
      file_size_bytes: 100,
      mime_type: "audio/mpeg",
      availability: "available",
      transcript_status: "missing",
      media_revision: null,
    })),
  };

  it("gives Media3 only leased local artwork, clearing it on account retirement", async () => {
    const release = vi.fn();
    mocks.coverRead.mockResolvedValueOnce({
      file: { uri: "file:///cache/scoped-cover.jpg", release },
    });
    const artworkUrl =
      "https://backend.test/api/content/audiobook/books/rss-book/cover";
    await audiobookPlaybackService.playQueue({
      items: queue.map((item) => ({ ...item, artworkUrl })),
      currentTrackId: queue[0].trackId,
    });
    const [request] = mocks.startMedia3Audio.mock.calls[0];
    expect(request.playbackGeneration).toBeGreaterThan(0);
    expect(request.artworkUrl).toBeUndefined();
    expect(
      request.queue.every(
        (item: AudiobookPlaybackQueueItem) => !item.artworkUrl,
      ),
    ).toBe(true);
    await vi.waitFor(() =>
      expect(media3Session.updateCurrentMetadata).toHaveBeenCalledWith({
        episodeId: queue[0].trackId,
        playbackGeneration: request.playbackGeneration,
        artworkUrl: "file:///cache/scoped-cover.jpg",
      }),
    );
    const [invalidate] = mocks.coverSubscribe.mock.calls[0];
    invalidate({ kind: "scope" });
    expect(release).toHaveBeenCalledOnce();
    expect(media3Session.updateCurrentMetadata).toHaveBeenLastCalledWith({
      episodeId: queue[0].trackId,
      playbackGeneration: request.playbackGeneration,
      artworkUrl: "",
    });
  });

  it("releases a delayed cover instead of applying it to the next chapter", async () => {
    const release = vi.fn();
    let resolve!: (value: unknown) => void;
    mocks.coverRead.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await audiobookPlaybackService.playQueue({
      items: [
        { ...queue[0], artworkUrl: "https://backend.test/cover" },
        queue[1],
      ],
      currentTrackId: queue[0].trackId,
    });
    await vi.waitFor(() => expect(mocks.coverRead).toHaveBeenCalledOnce());
    mocks.media3Listeners?.onStatus({
      mediaId: queue[1].trackId,
      positionMillis: 0,
      playing: true,
      isBuffering: false,
    });
    resolve({ file: { uri: "file:///cache/stale-cover.jpg", release } });
    await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    expect(media3Session.updateCurrentMetadata).not.toHaveBeenCalled();
  });

  it("keeps the chapter picker but never starts an HTTP RSS source", async () => {
    mocks.getTrackMediaAccess.mockResolvedValueOnce({
      audio_url: "http://publisher.test/chapter.mp3",
    });
    await audiobookPlaybackService.playBook({
      book: longBook,
      currentTrackId: "stable-0",
    });
    expect(audiobookPlaybackService.getSnapshot()).toMatchObject({
      currentTrackId: "stable-0",
      errorCode: "insecure_audio_source",
      isAudioPlaying: false,
      isAudioBuffering: false,
    });
    expect(audiobookPlaybackService.getActiveBook()).toBe(longBook);
    await audiobookPlaybackService.resume();
    await audiobookPlaybackService.retry();
    expect(mocks.getTrackMediaAccess).toHaveBeenCalledOnce();
    expect(mocks.startMedia3Audio).not.toHaveBeenCalled();
    expect(mocks.createAudioPlayer).not.toHaveBeenCalled();

    await audiobookPlaybackService.playBook({
      book: longBook,
      currentTrackId: "stable-1",
    });
    expect(audiobookPlaybackService.getSnapshot().errorCode).toBeNull();
    expect(mocks.startMedia3Audio).toHaveBeenCalledOnce();
  });

  it("keeps a retained chapter playable between blocked RSS sources without skipping ahead", async () => {
    const blocked = { ...queue[0], uri: "http://publisher.test/audio" };
    await audiobookPlaybackService.playQueue({
      items: [
        { ...blocked, trackId: "before" },
        queue[0],
        { ...blocked, trackId: "after" },
        queue[1],
      ],
      currentTrackId: queue[0].trackId,
    });
    expect(mocks.startMedia3Audio.mock.calls[0][0].queue).toMatchObject([
      { mediaId: queue[0].trackId, uri: "file:///chapter-a.mp3" },
    ]);
  });

  it("keeps a native insecure-source failure through idle ticks, not a new chapter", async () => {
    await audiobookPlaybackService.playQueue({
      items: queue,
      currentTrackId: queue[0].trackId,
    });
    mocks.media3Listeners?.onEvent({
      type: "playback_failed",
      category: "insecure_audio_source",
    });
    const idle = { playing: false, isBuffering: false, positionMillis: 0 };
    mocks.media3Listeners?.onStatus({ ...idle, mediaId: queue[0].trackId });
    expect(audiobookPlaybackService.getSnapshot().errorCode).toBe(
      "insecure_audio_source",
    );
    await audiobookPlaybackService.resume();
    expect(media3Session.resume).not.toHaveBeenCalled();
    mocks.media3Listeners?.onStatus({ ...idle, mediaId: queue[1].trackId });
    expect(audiobookPlaybackService.getSnapshot().errorCode).toBeNull();
  });

  it("reports an HTTP successor only when the secure chapter finishes", async () => {
    mocks.getTrackMediaAccess
      .mockResolvedValueOnce({ audio_url: "https://publisher.test/first" })
      .mockResolvedValueOnce({ audio_url: "http://publisher.test/second" });
    await audiobookPlaybackService.playBook({
      book: longBook,
      currentTrackId: "stable-0",
    });
    await vi.waitFor(() =>
      expect(mocks.getTrackMediaAccess).toHaveBeenCalledTimes(2),
    );
    expect(media3Session.appendQueue).not.toHaveBeenCalled();
    expect(audiobookPlaybackService.getSnapshot().errorCode).toBeNull();
    mocks.media3Listeners?.onStatus({
      mediaId: "stable-0",
      duration: 30,
      positionMillis: 30000,
      playing: false,
      isBuffering: false,
      didJustFinish: true,
    });
    expect(audiobookPlaybackService.getSnapshot().errorCode).toBe(
      "insecure_audio_source",
    );
  });

  it("replenishes native lookahead beyond eleven chapters without a mounted route", async () => {
    await audiobookPlaybackService.playBook({
      book: longBook,
      currentTrackId: "stable-0",
    });
    await vi.waitFor(() =>
      expect(media3Session.appendQueue).toHaveBeenCalledTimes(10),
    );
    mocks.media3Listeners?.onStatus({
      mediaId: "stable-5",
      mediaItemIndex: 5,
      duration: 30,
      positionMillis: 0,
      playing: true,
      isBuffering: false,
      didJustFinish: false,
    });
    await vi.waitFor(() =>
      expect(media3Session.appendQueue).toHaveBeenCalledTimes(14),
    );
    expect(
      media3Session.appendQueue.mock.calls.flatMap(([items]) =>
        items.map((item: any) => item.trackId),
      ),
    ).toEqual(longBook.chapters.slice(1).map((item) => item.track_id));
  });

  it("drains playing Media3 checkpoints without polling paused status", async () => {
    vi.useFakeTimers();
    try {
      await audiobookPlaybackService.playQueue({
        items: [queue[0]],
        currentTrackId: queue[0].trackId,
      });
      mocks.reconcileNativeSnapshots.mockClear();
      const deliverStatus = (playing: boolean) =>
        mocks.media3Listeners?.onStatus({
          mediaId: queue[0].trackId,
          mediaItemIndex: 0,
          duration: 100,
          playing,
          isBuffering: false,
        });
      deliverStatus(true);
      await vi.advanceTimersByTimeAsync(29_000);
      deliverStatus(true);
      expect(mocks.reconcileNativeSnapshots).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(2_000);
      deliverStatus(false);
      expect(mocks.reconcileNativeSnapshots).not.toHaveBeenCalled();
      deliverStatus(true);
      deliverStatus(true);
      expect(mocks.reconcileNativeSnapshots).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(31_000);
      deliverStatus(true);
      expect(mocks.reconcileNativeSnapshots).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("retries the current Media3 book when connectivity returns, not after teardown", async () => {
    onlineManager.setOnline(false);
    await audiobookPlaybackService.playQueue({
      items: [queue[0]],
      currentTrackId: queue[0].trackId,
    });
    mocks.reconcileNativeSnapshots.mockClear();
    onlineManager.setOnline(true);
    expect(mocks.reconcileNativeSnapshots).toHaveBeenCalledWith(
      expect.any(Function),
      {
        ownerScope: "account=a|backend=server",
        bookId: queue[0].bookId,
        origin: "remote",
      },
    );
    const [isCurrent] = mocks.reconcileNativeSnapshots.mock.calls[0];
    await audiobookPlaybackService.stop();
    expect(isCurrent()).toBe(false);
    mocks.reconcileNativeSnapshots.mockClear();
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
    expect(mocks.reconcileNativeSnapshots).not.toHaveBeenCalled();
  });

  it("stops at a missing offline chapter instead of skipping to the next downloaded file", async () => {
    onlineManager.setOnline(false);
    mocks.getDownload.mockImplementation(async (_book, id) =>
      id === "stable-1"
        ? null
        : {
            storageRef: `file:///${id}.mp3`,
            mediaRevision: `media-${id}`,
            nextTrackId: "stable-1",
          },
    );
    await audiobookPlaybackService.playBook({
      book: longBook,
      currentTrackId: "stable-0",
    });
    await vi.waitFor(() =>
      expect(mocks.getDownload).toHaveBeenCalledWith("rss-long", "stable-1"),
    );
    mocks.media3Listeners?.onStatus({
      mediaId: "stable-0",
      mediaItemIndex: 0,
      duration: 30,
      positionMillis: 30000,
      playing: false,
      isBuffering: false,
      didJustFinish: true,
    });
    await vi.waitFor(() =>
      expect(audiobookPlaybackService.getSnapshot().errorCode).toBe(
        "next_chapter_offline",
      ),
    );
    expect(mocks.getDownload).not.toHaveBeenCalledWith("rss-long", "stable-2");
    expect(media3Session.appendQueue).not.toHaveBeenCalled();
    expect(mocks.getTrackMediaAccess).not.toHaveBeenCalled();
  });

  it("detects a gap even when offline metadata contains only downloaded chapters", async () => {
    onlineManager.setOnline(false);
    mocks.getDownload.mockResolvedValue({
      storageRef: "file:///one.mp3",
      mediaRevision: "exact",
      nextTrackId: "stable-1",
    });
    await audiobookPlaybackService.playBook({
      book: {
        ...longBook,
        chapters: [longBook.chapters[0], longBook.chapters[2]],
      },
      currentTrackId: "stable-0",
    });
    await Promise.resolve();
    mocks.media3Listeners?.onStatus({
      mediaId: "stable-0",
      mediaItemIndex: 0,
      duration: 30,
      positionMillis: 30000,
      playing: false,
      isBuffering: false,
      didJustFinish: true,
    });
    expect(audiobookPlaybackService.getSnapshot().errorCode).toBe(
      "next_chapter_offline",
    );
    expect(mocks.getDownload).toHaveBeenCalledTimes(1);
  });

  it("does not start Expo audio after retirement while a seek is pending", async () => {
    mocks.platformOS = "ios";
    const seeking = Promise.withResolvers<void>();
    expoPlayer.seekTo.mockImplementationOnce(() => seeking.promise);
    const starting = audiobookPlaybackService.playQueue({
      items: queue,
      currentTrackId: queue[0].trackId,
      startPositionSeconds: 4,
    });
    await vi.waitFor(() => expect(expoPlayer.seekTo).toHaveBeenCalled());
    mocks.runtimeCurrent = false;
    await mobileAudioOwnership.stopActive();
    seeking.resolve();
    await starting;
    expect(expoPlayer.play).not.toHaveBeenCalled();
  });

  it("seeds a typed opaque native queue with retained file URLs and chapter ranges", async () => {
    await audiobookPlaybackService.playQueue({
      items: queue,
      currentTrackId: "atrk-opaque-a",
      startPositionSeconds: 4,
      playbackRate: 1.25,
    });

    expect(mocks.startMedia3Audio).toHaveBeenCalledWith(
      expect.objectContaining({
        mediaId: "atrk-opaque-a",
        mediaKind: "audiobook_chapter",
        bookId: "rss-book",
        trackId: "atrk-opaque-a",
        trackIndex: 7,
        startPositionSeconds: 4,
        startTimeSeconds: 10,
        endTimeSeconds: 40,
        syncScopeId: "account=a|backend=server",
        queue: [
          expect.objectContaining({
            mediaId: "atrk-opaque-a",
            trackIndex: 7,
            startTimeSeconds: 10,
            endTimeSeconds: 40,
          }),
          expect.objectContaining({
            mediaId: "atrk-opaque-b",
            trackIndex: 3,
          }),
        ],
      }),
      expect.any(Object),
    );

    mocks.media3Listeners?.onStatus?.({
      currentTime: 4,
      didJustFinish: false,
      duration: 30,
      durationMillis: 30_000,
      isBuffering: false,
      isLoaded: true,
      mediaId: "atrk-opaque-a",
      mediaItemIndex: 0,
      mediaKind: "audiobook_chapter",
      playbackState: 3,
      playing: true,
      positionMillis: 4_000,
      reason: "periodic",
      sourceGeneration: 1,
    });
    expect(audiobookPlaybackService.getSnapshot().audioPositionMillis).toBe(
      4_000,
    );

    mocks.media3Listeners?.onStatus?.({
      currentTime: 2,
      didJustFinish: false,
      duration: 45,
      durationMillis: 45_000,
      isBuffering: false,
      isLoaded: true,
      mediaId: "atrk-opaque-b",
      mediaItemIndex: 1,
      mediaKind: "audiobook_chapter",
      playbackState: 3,
      playing: true,
      positionMillis: 2_000,
      reason: "media_item_transition",
      sourceGeneration: 1,
    });

    expect(audiobookPlaybackService.getSnapshot()).toMatchObject({
      activeBookId: "rss-book",
      currentTrackId: "atrk-opaque-b",
      currentTrackIndex: 3,
      isAudioPlaying: true,
      isNativeQueue: true,
    });
  });

  it("normalizes shared-file Expo positions to the chapter-relative timeline", async () => {
    mocks.platformOS = "ios";

    await audiobookPlaybackService.playQueue({
      items: queue,
      currentTrackId: "atrk-opaque-a",
      startPositionSeconds: 4,
    });

    expect(expoPlayer.seekTo).toHaveBeenCalledWith(14);
    mocks.expoStatusListener?.({
      currentTime: 14,
      didJustFinish: false,
      duration: 120,
      isBuffering: false,
      isLoaded: true,
      playing: true,
    });

    expect(audiobookPlaybackService.getSnapshot()).toMatchObject({
      audioDurationMillis: 30_000,
      audioPositionMillis: 4_000,
      currentTrackId: "atrk-opaque-a",
      isNativeQueue: false,
    });
  });

  it("fails closed before publishing playback after an account runtime change", async () => {
    mocks.runtimeCurrent = false;

    await audiobookPlaybackService.playQueue({
      items: queue,
      currentTrackId: "atrk-opaque-a",
    });

    expect(mocks.startMedia3Audio).not.toHaveBeenCalled();
    expect(audiobookPlaybackService.getSnapshot().activeBookId).toBeNull();
  });

  it("releases native playback before handing ownership to intensive mode", async () => {
    await audiobookPlaybackService.playQueue({
      items: queue,
      currentTrackId: "atrk-opaque-a",
    });

    const intensive = await mobileAudioOwnership.claim({
      kind: "unified-intensive",
      ownerId: "intensive:rss-book:atrk-opaque-a",
      stop: vi.fn(),
    });

    expect(media3Session.remove).toHaveBeenCalledOnce();
    expect(audiobookPlaybackService.getSnapshot().activeBookId).toBeNull();
    expect(intensive.isCurrent()).toBe(true);
  });
});
