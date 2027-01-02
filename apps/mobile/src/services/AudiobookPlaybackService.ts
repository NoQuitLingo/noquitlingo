import {
  createAudioPlayer,
  setAudioModeAsync,
  type AudioPlayer,
  type AudioStatus,
} from "expo-audio";
import { Platform } from "react-native";
import {
  audiobookApi,
  authService,
  type AudiobookBook,
  type AudiobookChapter,
} from "@noquitlingo/api";
import { onlineManager } from "@tanstack/react-query";
import { getApiBaseUrl } from "../lib/platform-init";
import { notifyContentProgressChanged } from "@noquitlingo/shared";
import type { MediaFile } from "@noquitlingo/shared/client-cache";

import { getMobileMediaCache } from "../lib/mobileClientCache";
import { createMobileImageResource } from "../lib/mobileImageResource";
import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import {
  isMedia3AudioAvailable,
  startMedia3Audio,
  type Media3AudioSession,
  type Media3PcmPlaybackStatus,
} from "../features/podcast/media3Audio";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";
import {
  observeMobileActualAudio,
  mobileUsageActivity,
  type MobileActiveAudio,
} from "../telemetry/invitationActivity";
import { readExpoActualPlaying } from "../telemetry/nativePlayingTime";
import { audiobookProgressService } from "./AudiobookProgressService";
import {
  mobileAudioOwnership,
  type MobileAudioOwnershipLease,
} from "./MobileAudioOwnership";

const STATUS_INTERVAL_MS = 500;
const PLAYBACK_LOOKAHEAD_CHAPTERS = 10;
// Read the native 30 s ledger on active status delivery, not a background JS timer.
const MEDIA3_PROGRESS_DRAIN_INTERVAL_MS = 30_000;
const IOS_CHECKPOINT_INTERVAL_MS = 5_000;
const CLIP_END_EPSILON_SECONDS = 0.25;
const LOCK_SCREEN_OPTIONS = {
  showSeekBackward: true,
  showSeekForward: true,
};

export type AudiobookPlaybackQueueItem = {
  artist?: string | null;
  artworkUrl?: string | null;
  bookId: string;
  bookTitle: string;
  durationSeconds: number;
  endTimeSeconds?: number | null;
  mediaRevision: string | null;
  origin: "local" | "remote";
  startTimeSeconds?: number;
  title: string;
  trackId: string;
  trackIndex: number;
  uri: string;
  nextTrackId?: string | null;
};

export type AudiobookPlaybackState = {
  activeBookId: string | null;
  artworkUrl: string | null;
  audioDurationMillis: number;
  audioPositionMillis: number;
  bookTitle: string | null;
  currentTrackId: string | null;
  currentTrackIndex: number | null;
  currentTrackTitle: string | null;
  errorCode: string | null;
  isAudioBuffering: boolean;
  isAudioPlaying: boolean;
  isAudioReady: boolean;
  isNativeQueue: boolean;
  playbackRate: number;
};

const INITIAL_STATE: AudiobookPlaybackState = {
  activeBookId: null,
  artworkUrl: null,
  audioDurationMillis: 1,
  audioPositionMillis: 0,
  bookTitle: null,
  currentTrackId: null,
  currentTrackIndex: null,
  currentTrackTitle: null,
  errorCode: null,
  isAudioBuffering: false,
  isAudioPlaying: false,
  isAudioReady: false,
  isNativeQueue: false,
  playbackRate: 1,
};

function clampRate(rate: number) {
  return Math.min(2, Math.max(0.25, Number.isFinite(rate) ? rate : 1));
}

function itemDurationSeconds(item: AudiobookPlaybackQueueItem, native = 0) {
  if (item.durationSeconds > 0) return item.durationSeconds;
  const start = Math.max(0, item.startTimeSeconds ?? 0);
  const end = item.endTimeSeconds;
  if (typeof end === "number" && end > start) return end - start;
  return Math.max(0, native - start);
}

function isInsecureRssAudio(
  book: AudiobookBook | null,
  item: AudiobookPlaybackQueueItem,
) {
  return (
    (book?.source_kind === "rss" || item.bookId.startsWith("rss-")) &&
    /^http:/i.test(item.uri.trimStart())
  );
}

class AudiobookPlaybackService {
  private state = INITIAL_STATE;
  private listeners = new Set<() => void>();
  private queue: AudiobookPlaybackQueueItem[] = [];
  private book: AudiobookBook | null = null;
  private lookahead: Promise<void> | null = null;
  private nextChapterError:
    "next_chapter_offline" | "insecure_audio_source" | null = null;
  private currentIndex = -1;
  private commandGeneration = 0;
  private ownerScopeId: string | null = null;
  private runtimeCurrent: (() => boolean) | null = null;
  private ownershipLease: MobileAudioOwnershipLease | null = null;
  private invitationAudio: MobileActiveAudio | null = null;
  private learningAttempt: ReturnType<
    typeof mobileUsageActivity.beginAttempt
  > | null = null;
  private media3Session: Media3AudioSession | null = null;
  private blockedMedia3NextChapterId: string | null = null;
  private unsubscribeMedia3Reconnect: (() => void) | null = null;
  private media3ProgressDrainInFlight = false;
  private nextMedia3ProgressDrainAt = 0;
  private expoPlayer: AudioPlayer | null = null;
  private expoSubscription: { remove: () => void } | null = null;
  private disposePlayerArtwork: (() => void) | null = null;
  private iosCheckpointTimer: ReturnType<typeof setInterval> | null = null;
  private expoTransitionInFlight = false;
  private progressWrite = Promise.resolve();

  getSnapshot = () => this.state;

  // The player chapter picker uses the admitted book, not the bounded native
  // lookahead queue or a second network request (including offline playback).
  getActiveBook = () =>
    this.runtimeCurrent?.() &&
    this.ownershipLease?.isCurrent() &&
    this.book?.id === this.state.activeBookId
      ? this.book
      : null;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  async init() {
    await setAudioModeAsync({
      allowsRecording: false,
      playsInSilentMode: true,
      shouldPlayInBackground: true,
      interruptionMode: "doNotMix",
      interruptionModeAndroid: "doNotMix",
      shouldRouteThroughEarpiece: false,
    });
    await audiobookProgressService.reconcileNativeSnapshots();
  }

  async playBook(input: {
    book: AudiobookBook;
    currentTrackId: string;
    startPositionSeconds?: number;
    resumeDurationSeconds?: number;
    playbackRate?: number;
  }) {
    const generation = ++this.commandGeneration;
    const isCurrent = authService.captureRuntimeGuard();
    const chapter = input.book.chapters.find(
      (item) => item.track_id === input.currentTrackId,
    );
    if (!chapter) throw new Error("Audiobook chapter is unavailable");
    const current = await this.resolveChapter(input.book, chapter);
    if (!isCurrent() || generation !== this.commandGeneration) return;
    await this.playQueue({ ...input, items: [current] });
  }

  private async resolveChapter(
    book: AudiobookBook,
    chapter: AudiobookChapter,
  ): Promise<AudiobookPlaybackQueueItem> {
    const { audiobookDownloadService } =
      await import("./AudiobookDownloadService");
    const retained = await audiobookDownloadService.get(
      book.id,
      chapter.track_id,
    );
    const absoluteUrl = (url: string) =>
      /^[a-z][a-z\d+.-]*:/i.test(url)
        ? url
        : `${getApiBaseUrl()}${url.startsWith("/") ? "" : "/"}${url}`;
    if (!retained && !onlineManager.isOnline())
      throw new Error("Audiobook chapter is unavailable offline");
    const access = retained
      ? null
      : book.source_kind === "rss" || book.id.startsWith("rss-")
        ? await audiobookApi.getTrackMediaAccess(book.id, chapter.track_id)
        : await audiobookApi.getMediaAccess(book.id, chapter.track_index);
    return {
      bookId: book.id,
      bookTitle: book.title,
      artist: book.author,
      artworkUrl:
        retained?.artworkStorageRef ||
        (book.cover_image_url ? absoluteUrl(book.cover_image_url) : null),
      title: chapter.title,
      trackId: chapter.track_id,
      trackIndex: chapter.track_index,
      durationSeconds: chapter.duration_seconds ?? 0,
      startTimeSeconds: chapter.start_time_seconds ?? 0,
      endTimeSeconds: chapter.end_time_seconds,
      origin: "remote",
      mediaRevision:
        retained?.mediaRevision ??
        (access && "source_revision" in access ? access.source_revision : null),
      uri: retained?.storageRef ?? absoluteUrl(access!.audio_url),
      nextTrackId: retained?.nextTrackId,
    };
  }

  private fillLookahead(
    generation: number,
    lease: MobileAudioOwnershipLease,
  ): Promise<void> {
    if (this.lookahead) return this.lookahead;
    if (
      !this.book ||
      this.nextChapterError ||
      !this.isCurrent(generation, lease)
    )
      return Promise.resolve();
    const book = this.book;
    const chapters = [...book.chapters]
      .filter((item) => item.availability === "available")
      .sort((a, b) => a.display_order - b.display_order);
    const work = (async () => {
      while (
        this.isCurrent(generation, lease) &&
        this.queue.length - this.currentIndex - 1 < PLAYBACK_LOOKAHEAD_CHAPTERS
      ) {
        const last = this.queue[this.queue.length - 1];
        const index = chapters.findIndex(
          (item) => item.track_id === last.trackId,
        );
        const next = chapters[index + 1];
        // An offline snapshot may contain chapters 1 and 3 but not 2. Retained
        // stable-ID continuity prevents treating those files as adjacent.
        if (last.nextTrackId && last.nextTrackId !== next?.track_id) {
          this.nextChapterError = "next_chapter_offline";
          break;
        }
        if (!next) break;
        let queued: AudiobookPlaybackQueueItem | null = null;
        try {
          const resolved = await this.resolveChapter(book, next);
          if (!this.isCurrent(generation, lease)) return;
          // Don't interrupt a playable chapter or queue an insecure successor.
          if (isInsecureRssAudio(book, resolved)) {
            this.nextChapterError = "insecure_audio_source";
            break;
          }
          const session = this.media3Session;
          this.queue.push(resolved);
          queued = resolved;
          if (session) {
            const result = await session.appendQueue([
              this.nativeQueueItem(resolved),
            ]);
            if (!this.isCurrent(generation, lease)) return;
            if (!result.appended) {
              this.queue.pop();
              this.nextChapterError = "next_chapter_offline";
              break;
            }
          }
        } catch {
          if (this.isCurrent(generation, lease)) {
            if (queued && this.queue[this.queue.length - 1] === queued)
              this.queue.pop();
            this.nextChapterError = "next_chapter_offline";
          }
          break;
        }
      }
    })();
    this.lookahead = work;
    void work.finally(() => {
      if (this.lookahead === work) this.lookahead = null;
      if (
        this.isCurrent(generation, lease) &&
        this.nextChapterError &&
        this.currentIndex === this.queue.length - 1 &&
        this.state.isAudioReady &&
        this.state.audioPositionMillis >=
          this.state.audioDurationMillis - CLIP_END_EPSILON_SECONDS * 1000
      ) {
        this.patch({
          errorCode: this.nextChapterError,
          isAudioBuffering: false,
        });
      }
    });
    return work;
  }

  private nativeQueueItem(item: AudiobookPlaybackQueueItem) {
    return {
      artist: item.artist || item.bookTitle,
      artworkUrl: item.artworkUrl?.startsWith("file://")
        ? item.artworkUrl
        : undefined,
      bookId: item.bookId,
      durationSeconds: item.durationSeconds || undefined,
      endTimeSeconds: item.endTimeSeconds ?? undefined,
      mediaId: item.trackId,
      mediaKind: "audiobook_chapter" as const,
      mediaRevision: item.mediaRevision ?? undefined,
      origin: item.origin,
      startTimeSeconds: item.startTimeSeconds,
      title: item.title,
      trackId: item.trackId,
      trackIndex: item.trackIndex,
      uri: item.uri,
    };
  }

  async playQueue(input: {
    book?: AudiobookBook;
    items: AudiobookPlaybackQueueItem[];
    currentTrackId: string;
    startPositionSeconds?: number;
    resumeDurationSeconds?: number;
    playbackRate?: number;
  }) {
    const queue = input.items.filter(
      (item) => item.uri && item.bookId && item.trackId,
    );
    const selected = queue.findIndex(
      (item) => item.trackId === input.currentTrackId,
    );
    if (selected < 0) throw new Error("Audiobook chapter is unavailable");

    // A supplied queue, like lookahead, must not cross an insecure chapter.
    const book = input.book ?? null;
    let first = selected;
    let end = selected + 1;
    while (first > 0 && !isInsecureRssAudio(book, queue[first - 1])) first--;
    while (end < queue.length && !isInsecureRssAudio(book, queue[end])) end++;
    const items = queue.slice(first, end);
    const currentIndex = selected - first;

    const generation = ++this.commandGeneration;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const localIdentityCurrent = authService.captureLocalAdmissionGuard();
    const [persistenceScope] = await Promise.all([
      getActiveMobilePersistenceScope(),
      audiobookProgressService.reconcileNativeSnapshots(runtimeCurrent),
    ]);
    if (!runtimeCurrent() || generation !== this.commandGeneration) return;

    const current = items[currentIndex];
    const lease = await mobileAudioOwnership.claim({
      kind: "audiobook-normal",
      ownerId: "audiobook-normal",
      pause: () => this.pause(),
      beforeRetire: () => this.invitationAudio?.dispose(),
      stop: () => this.stopOwned(false),
    });
    if (
      !lease.isCurrent() ||
      !runtimeCurrent() ||
      generation !== this.commandGeneration
    ) {
      lease.release();
      return;
    }

    await this.teardownPlayers();
    if (
      !lease.isCurrent() ||
      !runtimeCurrent() ||
      generation !== this.commandGeneration
    ) {
      lease.release();
      return;
    }

    this.ownershipLease = lease;
    this.learningAttempt?.dispose();
    this.learningAttempt = mobileUsageActivity.beginAttempt(
      "audiobook",
      localIdentityCurrent,
    );
    this.ownerScopeId = persistenceScope.scopeId;
    this.runtimeCurrent = runtimeCurrent;
    this.queue = items;
    this.book = book;
    this.lookahead = null;
    this.nextChapterError = end < queue.length ? "insecure_audio_source" : null;
    this.currentIndex = currentIndex;
    const playbackRate = clampRate(input.playbackRate ?? 1);
    // This display hint must never become a clip boundary or queue metadata.
    const hint = input.resumeDurationSeconds ?? 0;
    const initialDuration =
      itemDurationSeconds(current) ||
      (Number.isFinite(hint) && hint > (input.startPositionSeconds ?? 0)
        ? hint
        : 0);
    const insecure = isInsecureRssAudio(this.book, current);
    this.publishForItem(current, {
      errorCode: insecure ? "insecure_audio_source" : null,
      isAudioBuffering: !insecure,
      isAudioPlaying: false,
      isAudioReady: false,
      isNativeQueue: false,
      playbackRate,
      audioPositionMillis: Math.max(0, input.startPositionSeconds ?? 0) * 1000,
      audioDurationMillis: Math.max(1, initialDuration * 1000),
    });

    // Keep the chapter picker available, but never give HTTP audio to a player.
    if (insecure) return;

    if (Platform.OS === "android" && isMedia3AudioAvailable()) {
      const session = await startMedia3Audio(
        {
          artist: current.artist || current.bookTitle,
          artworkUrl: current.artworkUrl?.startsWith("file://")
            ? current.artworkUrl
            : undefined,
          bookId: current.bookId,
          cacheOwnerScope: authService.getSessionScope(),
          durationSeconds: current.durationSeconds || undefined,
          emitPcm: false,
          endTimeSeconds: current.endTimeSeconds ?? undefined,
          isPlaying: true,
          mediaId: current.trackId,
          mediaKind: "audiobook_chapter",
          mediaRevision: current.mediaRevision ?? undefined,
          origin: current.origin,
          playbackGeneration: generation,
          playbackRate,
          queue: items.map((item) => this.nativeQueueItem(item)),
          startPositionSeconds: Math.max(0, input.startPositionSeconds ?? 0),
          startTimeSeconds: current.startTimeSeconds,
          syncScopeId: persistenceScope.scopeId,
          title: current.title,
          trackId: current.trackId,
          trackIndex: current.trackIndex,
          uri: current.uri,
        },
        {
          onEvent: (event) => {
            if (!this.isCurrent(generation, lease)) return;
            if (
              !this.blockedMedia3NextChapterId &&
              (event.type === "playback_failed" ||
                event.type === "start_failed")
            ) {
              this.patch({
                errorCode:
                  typeof event.category === "string"
                    ? event.category
                    : "playback_failed",
                isAudioBuffering: false,
                isAudioPlaying: false,
              });
            }
            if (
              event.type === "item_completed" ||
              event.type === "media_item_transition"
            ) {
              void audiobookProgressService
                .reconcileNativeSnapshots(() =>
                  this.isCurrent(generation, lease),
                )
                .catch((error) => this.reportNativeProgressFailure(error));
            }
          },
          onStatus: (status) =>
            this.handleMedia3Status(status, generation, lease),
        },
      );
      if (!this.isCurrent(generation, lease)) {
        await session?.remove();
        return;
      }
      if (session) {
        this.media3Session = session;
        // The first native tick can precede its first checkpoint write.
        this.nextMedia3ProgressDrainAt =
          Date.now() + MEDIA3_PROGRESS_DRAIN_INTERVAL_MS;
        this.unsubscribeMedia3Reconnect = onlineManager.subscribe((online) => {
          if (!online || !this.isCurrent(generation, lease)) return;
          const item = this.currentItem();
          if (!item) return;
          void audiobookProgressService
            .reconcileNativeSnapshots(() => this.isCurrent(generation, lease), {
              ownerScope: persistenceScope.scopeId,
              bookId: item.bookId,
              origin: item.origin,
            })
            .catch((error) => this.reportNativeProgressFailure(error));
        });
        this.invitationAudio = observeMobileActualAudio(
          () => session.getActualPlayingSnapshot(),
          () =>
            this.media3Session === session &&
            lease.isCurrent() &&
            localIdentityCurrent(),
          "audiobook",
        );
        this.patch({ isNativeQueue: true });
        this.bindMedia3Artwork(generation, lease);
        void this.fillLookahead(generation, lease);
        return;
      }
    }

    await this.startExpoItem(
      currentIndex,
      Math.max(0, input.startPositionSeconds ?? 0),
      playbackRate,
      generation,
      lease,
      initialDuration,
    );
    void this.fillLookahead(generation, lease);
  }

  async pause() {
    if (this.media3Session) {
      this.media3Session.pause();
      this.patch({ isAudioPlaying: false, isAudioBuffering: false });
      setTimeout(
        () => void audiobookProgressService.reconcileNativeSnapshots(),
        50,
      );
      return;
    }
    if (!this.expoPlayer) return;
    await Promise.resolve(this.expoPlayer.pause());
    this.patch({ isAudioPlaying: false, isAudioBuffering: false });
    await this.checkpoint();
  }

  async resume() {
    if (this.state.errorCode === "insecure_audio_source") return;
    const lease = this.ownershipLease;
    const generation = this.commandGeneration;
    if (!lease || !this.isCurrent(generation, lease)) return;
    if (
      this.state.errorCode === "next_chapter_offline" &&
      !this.blockedMedia3NextChapterId
    ) {
      this.nextChapterError = null;
      await this.fillLookahead(generation, lease);
      if (!this.isCurrent(generation, lease)) return;
      if (this.blockedMedia3NextChapterId) {
        this.media3Session?.resume();
        return;
      }
      if (this.nextChapterError && this.currentIndex === this.queue.length - 1)
        return;
      this.patch({ errorCode: null });
      if (!this.media3Session && this.queue[this.currentIndex + 1]) {
        await this.startExpoItem(
          this.currentIndex + 1,
          0,
          this.state.playbackRate,
          generation,
          lease,
        );
        return;
      }
    }
    if (this.media3Session) {
      // Native may still be holding the queued successor. Wait for its status.
      this.media3Session.resume();
      return;
    }
    if (!this.expoPlayer) return;
    await Promise.resolve(this.expoPlayer.play());
    this.patch({ isAudioPlaying: true, isAudioBuffering: false });
  }

  async retry() {
    const lease = this.ownershipLease;
    if (!lease || !this.isCurrent(this.commandGeneration, lease)) return;
    const { errorCode, currentTrackId, audioPositionMillis, playbackRate } =
      this.state;
    if (errorCode === "insecure_audio_source") return;
    if (!errorCode || errorCode === "next_chapter_offline") {
      await this.resume();
      return;
    }
    const book = this.getActiveBook();
    if (!book || !currentTrackId) return;
    await this.playBook({
      book,
      currentTrackId,
      startPositionSeconds: audioPositionMillis / 1000,
      playbackRate,
    });
  }

  async seek(seconds: number) {
    const item = this.currentItem();
    if (!item) return;
    const duration = itemDurationSeconds(
      item,
      this.state.audioDurationMillis / 1000,
    );
    const target = Math.max(0, Math.min(seconds, duration || seconds));
    this.patch({ audioPositionMillis: target * 1000 });
    if (this.media3Session) {
      this.media3Session.seek(target);
      setTimeout(
        () => void audiobookProgressService.reconcileNativeSnapshots(),
        50,
      );
      return;
    }
    await this.expoPlayer?.seekTo(
      Math.max(0, item.startTimeSeconds ?? 0) + target,
    );
    await this.checkpoint();
  }

  setPlaybackRate(rate: number) {
    const safeRate = clampRate(rate);
    this.media3Session?.setPlaybackRate(safeRate);
    if (this.expoPlayer) {
      this.expoPlayer.shouldCorrectPitch = true;
      this.expoPlayer.setPlaybackRate(safeRate);
    }
    this.patch({ playbackRate: safeRate });
  }

  async checkpoint() {
    this.invitationAudio?.checkpoint();
    if (this.media3Session) {
      await audiobookProgressService.reconcileNativeSnapshots();
      return;
    }
    const item = this.currentItem();
    if (
      !this.expoPlayer ||
      !item ||
      !this.ownerScopeId ||
      !this.runtimeCurrent?.()
    )
      return;
    this.queueProgress(item, false);
    await this.progressWrite;
  }

  async stop() {
    const lease = this.ownershipLease;
    this.ownershipLease = null;
    lease?.release();
    await this.stopOwned(true);
  }

  private async stopOwned(_releaseRequested: boolean) {
    this.learningAttempt?.dispose();
    this.learningAttempt = null;
    ++this.commandGeneration;
    if (this.expoPlayer) await this.checkpoint();
    await this.teardownPlayers();
    this.queue = [];
    this.book = null;
    this.lookahead = null;
    this.nextChapterError = null;
    this.currentIndex = -1;
    this.ownerScopeId = null;
    this.runtimeCurrent = null;
    this.ownershipLease = null;
    this.publish(INITIAL_STATE);
  }

  private async teardownPlayers() {
    this.invitationAudio?.dispose();
    this.invitationAudio = null;
    this.stopIosCheckpointTimer();
    this.disposePlayerArtwork?.();
    this.disposePlayerArtwork = null;
    this.expoSubscription?.remove();
    this.expoSubscription = null;
    const expoPlayer = this.expoPlayer;
    this.expoPlayer = null;
    if (expoPlayer) {
      try {
        expoPlayer.clearLockScreenControls();
        await Promise.resolve(expoPlayer.pause());
        expoPlayer.remove();
      } catch {
        // The player may already have been detached by the native runtime.
      }
    }
    this.unsubscribeMedia3Reconnect?.();
    this.unsubscribeMedia3Reconnect = null;
    const media3 = this.media3Session;
    this.media3Session = null;
    this.blockedMedia3NextChapterId = null;
    if (media3) {
      await media3.remove();
      const runtimeCurrent = this.runtimeCurrent;
      await (runtimeCurrent
        ? audiobookProgressService.reconcileNativeSnapshots(runtimeCurrent)
        : audiobookProgressService.reconcileNativeSnapshots());
    }
  }

  private async startExpoItem(
    index: number,
    relativeStartSeconds: number,
    playbackRate: number,
    generation: number,
    lease: MobileAudioOwnershipLease,
    initialDuration?: number,
  ) {
    const item = this.queue[index];
    if (!item || !this.isCurrent(generation, lease)) return;
    this.disposePlayerArtwork?.();
    this.disposePlayerArtwork = null;
    this.invitationAudio?.dispose();
    this.invitationAudio = null;
    this.expoSubscription?.remove();
    this.expoSubscription = null;
    const oldPlayer = this.expoPlayer;
    this.expoPlayer = null;
    if (oldPlayer) {
      try {
        oldPlayer.clearLockScreenControls();
        await Promise.resolve(oldPlayer.pause());
        oldPlayer.remove();
      } catch {
        // Ignore a duplicate native teardown.
      }
    }

    if (!this.isCurrent(generation, lease)) return;
    this.currentIndex = index;
    this.expoTransitionInFlight = false;
    this.publishForItem(item, {
      audioDurationMillis: Math.max(
        1,
        (initialDuration ?? itemDurationSeconds(item)) * 1000,
      ),
      audioPositionMillis: relativeStartSeconds * 1000,
      errorCode: null,
      isAudioBuffering: true,
      isAudioPlaying: false,
      isAudioReady: false,
      isNativeQueue: false,
      playbackRate,
    });
    try {
      const player = createAudioPlayer(
        { uri: item.uri },
        { updateInterval: STATUS_INTERVAL_MS },
      );
      const absoluteStart =
        Math.max(0, item.startTimeSeconds ?? 0) + relativeStartSeconds;
      let positioning = absoluteStart > 0;
      const subscription = player.addListener(
        "playbackStatusUpdate",
        (status: AudioStatus) => {
          if (!this.isCurrent(generation, lease) || player !== this.expoPlayer)
            return;
          // AVPlayer can publish readiness at time zero before completing
          // its initial seek. It isn't a new cursor for this chapter.
          if (positioning && status.currentTime === 0) {
            const duration = itemDurationSeconds(item, status.duration);
            if (Number.isFinite(duration) && duration > 0)
              this.patch({ audioDurationMillis: duration * 1000 });
            return;
          }
          this.handleExpoStatus(status, item, generation, lease);
        },
      );
      this.expoPlayer = player;
      this.expoSubscription = subscription;
      const localIdentityCurrent = authService.captureLocalAdmissionGuard();
      this.invitationAudio = observeMobileActualAudio(
        () => readExpoActualPlaying(player),
        () =>
          this.expoPlayer === player &&
          lease.isCurrent() &&
          localIdentityCurrent(),
        "audiobook",
      );
      player.shouldCorrectPitch = true;
      player.setPlaybackRate(playbackRate);
      if (positioning) {
        try {
          await player.seekTo(absoluteStart);
        } finally {
          positioning = false;
        }
      }
      if (!this.isCurrent(generation, lease) || player !== this.expoPlayer)
        return;
      try {
        const metadata = {
          albumTitle: item.bookTitle,
          artist: item.artist || item.bookTitle,
          artworkUrl: item.artworkUrl?.startsWith("file://")
            ? item.artworkUrl
            : undefined,
          title: item.title,
        };
        player.setActiveForLockScreen(true, metadata, LOCK_SCREEN_OPTIONS);
        if (item.artworkUrl && !metadata.artworkUrl) {
          this.disposePlayerArtwork = this.bindPlayerArtwork(
            item.artworkUrl,
            () =>
              this.isCurrent(generation, lease) && this.expoPlayer === player,
            (artworkUrl) =>
              player.updateLockScreenMetadata({ ...metadata, artworkUrl }),
          );
        }
      } catch (error) {
        reportMobileActionFailure(error, {
          operation: "audiobook.lock_screen_controls.activate",
          severity: "warning",
        });
      }
      player.play();
      this.patch({
        isAudioBuffering: !player.isLoaded,
        isAudioPlaying: true,
        isAudioReady: player.isLoaded,
      });
      this.startIosCheckpointTimer();
    } catch (error) {
      if (!this.isCurrent(generation, lease)) return;
      reportMobileActionFailure(error, { operation: "audiobook.audio.load" });
      this.patch({
        errorCode: "audio_load_failed",
        isAudioBuffering: false,
        isAudioPlaying: false,
        isAudioReady: false,
      });
    }
  }

  private bindMedia3Artwork(
    generation: number,
    lease: MobileAudioOwnershipLease,
  ) {
    this.disposePlayerArtwork?.();
    this.disposePlayerArtwork = null;
    const session = this.media3Session;
    const item = this.currentItem();
    if (!session || !item?.artworkUrl || item.artworkUrl.startsWith("file://"))
      return;
    this.disposePlayerArtwork = this.bindPlayerArtwork(
      item.artworkUrl,
      () =>
        this.isCurrent(generation, lease) &&
        this.media3Session === session &&
        this.currentItem() === item,
      (artworkUrl) => {
        // Native checks the stable media ID as well. Empty clears a revoked file.
        void session.updateCurrentMetadata({
          episodeId: item.trackId,
          playbackGeneration: generation,
          artworkUrl: artworkUrl ?? "",
        });
      },
    );
  }

  private bindPlayerArtwork(
    url: string,
    isCurrent: () => boolean,
    update: (uri?: string) => void,
  ) {
    // System artwork loaders have no session headers. Resolve remote art
    // through the scoped image owner, never a protected URL or transient file.
    const cache = getMobileMediaCache();
    const admission = cache.getAdmission();
    const controller = new AbortController();
    let file: MediaFile | null = null;
    let resourceKey: string | undefined;
    const release = () => {
      controller.abort();
      file?.release();
      file = null;
    };
    const unsubscribe = cache.subscribe((change) => {
      if (
        change.kind !== "scope" &&
        (change.scope !== admission.scope ||
          (change.key && change.key !== resourceKey))
      )
        return;
      const published = file !== null;
      release();
      if (published && isCurrent()) {
        try {
          update();
        } catch {
          // The native player may already be detaching.
        }
      }
    });
    void (async () => {
      const resource = await createMobileImageResource(url, getApiBaseUrl());
      if (!resource || controller.signal.aborted || !isCurrent()) return;
      resourceKey = resource.key;
      const result = await cache.read(resource, { signal: controller.signal });
      if (
        !result.transient &&
        result.file?.uri.startsWith("file://") &&
        !controller.signal.aborted &&
        cache.getAdmission() === admission &&
        isCurrent()
      ) {
        file = result.file;
        update(file.uri);
      } else {
        result.file?.release();
      }
    })().catch(() => release()); // Missing art must not gate or pause playback.
    return () => {
      unsubscribe();
      release();
    };
  }

  private handleExpoStatus(
    status: AudioStatus,
    item: AudiobookPlaybackQueueItem,
    generation: number,
    lease: MobileAudioOwnershipLease,
  ) {
    this.invitationAudio?.status(
      status.isLoaded && status.playing && !status.isBuffering,
      !status.isLoaded || status.playing || status.isBuffering,
    );
    if (!status.isLoaded) return;
    // Media3 clipping exposes a chapter-relative timeline even when the source
    // is one shared file. Expo Audio uses the absolute source timeline and is
    // normalized separately in handleExpoStatus.
    const durationSeconds = itemDurationSeconds(item, status.duration);
    const positionSeconds = Math.max(
      0,
      status.currentTime - Math.max(0, item.startTimeSeconds ?? 0),
    );
    this.patch({
      audioDurationMillis:
        durationSeconds > 0
          ? durationSeconds * 1000
          : this.state.audioDurationMillis,
      audioPositionMillis:
        (durationSeconds > 0
          ? Math.min(positionSeconds, durationSeconds)
          : positionSeconds) * 1000,
      isAudioBuffering: status.isBuffering,
      isAudioPlaying: status.playing,
      isAudioReady: true,
    });
    const clipEnded =
      durationSeconds > 0 &&
      positionSeconds >= durationSeconds - CLIP_END_EPSILON_SECONDS;
    if (!this.expoTransitionInFlight && (status.didJustFinish || clipEnded)) {
      this.expoTransitionInFlight = true;
      this.expoPlayer?.pause();
      void this.advanceExpoQueue(item, generation, lease);
    }
  }

  private async advanceExpoQueue(
    completed: AudiobookPlaybackQueueItem,
    generation: number,
    lease: MobileAudioOwnershipLease,
  ) {
    this.queueProgress(completed, true);
    await this.progressWrite;
    if (!this.isCurrent(generation, lease)) return;
    await this.fillLookahead(generation, lease);
    if (!this.isCurrent(generation, lease)) return;
    const nextIndex = this.currentIndex + 1;
    if (nextIndex >= this.queue.length) {
      this.patch({
        isAudioBuffering: false,
        isAudioPlaying: false,
        errorCode: this.nextChapterError,
      });
      return;
    }
    await this.startExpoItem(
      nextIndex,
      0,
      this.state.playbackRate,
      generation,
      lease,
    );
  }

  private handleMedia3Status(
    status: Media3PcmPlaybackStatus,
    generation: number,
    lease: MobileAudioOwnershipLease,
  ) {
    if (!this.isCurrent(generation, lease)) return;
    this.blockedMedia3NextChapterId = status.blockedNextChapterId ?? null;
    const held = this.blockedMedia3NextChapterId !== null;
    const playing = !held && status.playing;
    const buffering = !held && status.isBuffering;
    this.invitationAudio?.status(
      status.isLoaded && playing && !buffering,
      !status.isLoaded || playing || buffering,
    );
    const indexById = this.queue.findIndex(
      (item) => item.trackId === status.mediaId,
    );
    const statusIndex =
      typeof status.mediaItemIndex === "number" ? status.mediaItemIndex : -1;
    const reportedIndex = indexById >= 0 ? indexById : statusIndex;
    const nextIndex = this.queue[reportedIndex]
      ? reportedIndex
      : this.currentIndex;
    const item = this.queue[nextIndex];
    if (!item) return;
    const changedChapter = this.currentIndex !== nextIndex;
    const wasPlaying = this.state.isAudioPlaying;
    // Media3 continues publishing idle ticks after a terminal cleartext failure
    // (including a redirect from HTTPS). An idle tick isn't a recovery.
    if (
      !changedChapter &&
      !playing &&
      !held &&
      this.state.errorCode === "insecure_audio_source"
    )
      return;
    this.currentIndex = nextIndex;
    this.publishForItem(item, {
      audioDurationMillis: Math.max(
        1,
        itemDurationSeconds(item, status.duration) * 1000,
      ),
      audioPositionMillis: Math.max(0, status.positionMillis),
      errorCode: held
        ? "next_chapter_offline"
        : status.didJustFinish && nextIndex === this.queue.length - 1
          ? this.nextChapterError
          : null,
      isAudioBuffering: buffering,
      isAudioPlaying: playing,
      isAudioReady: true,
      isNativeQueue: true,
      playbackRate: this.state.playbackRate,
    });
    if (changedChapter) this.bindMedia3Artwork(generation, lease);
    if (changedChapter && !held) void this.fillLookahead(generation, lease);
    if (status.didJustFinish && wasPlaying) {
      void audiobookProgressService
        .reconcileNativeSnapshots(() => this.isCurrent(generation, lease))
        .catch((error) => this.reportNativeProgressFailure(error));
    } else if (playing && !buffering && this.media3Session) {
      const now = Date.now();
      if (
        !this.media3ProgressDrainInFlight &&
        now >= this.nextMedia3ProgressDrainAt
      ) {
        this.nextMedia3ProgressDrainAt =
          now + MEDIA3_PROGRESS_DRAIN_INTERVAL_MS;
        this.media3ProgressDrainInFlight = true;
        void audiobookProgressService
          .reconcileNativeSnapshots(() => this.isCurrent(generation, lease))
          .catch((error) => this.reportNativeProgressFailure(error))
          .finally(() => {
            this.media3ProgressDrainInFlight = false;
          });
      }
    }
  }

  private reportNativeProgressFailure(error: unknown) {
    reportMobileActionFailure(error, {
      operation: "audiobook.progress.native_owner",
      severity: "warning",
    });
  }

  private queueProgress(item: AudiobookPlaybackQueueItem, finished: boolean) {
    const scopeId = this.ownerScopeId;
    const runtimeCurrent = this.runtimeCurrent;
    if (!scopeId || !runtimeCurrent?.()) return;
    const positionSeconds = finished
      ? this.state.audioDurationMillis / 1000
      : this.state.audioPositionMillis / 1000;
    this.progressWrite = this.progressWrite
      .catch(() => undefined)
      .then(async () => {
        if (!runtimeCurrent()) return;
        const staged = await audiobookProgressService.stage({
          scopeId,
          snapshot: {
            bookId: item.bookId,
            origin: item.origin,
            trackIndex: item.trackIndex,
            trackId: item.trackId,
            mediaRevision: item.mediaRevision,
            positionSeconds,
            durationSeconds: this.state.audioDurationMillis / 1000,
            isFinished: finished,
            lastMode: "listen",
          },
        });
        if (!runtimeCurrent()) return;
        await audiobookProgressService.sync(staged, runtimeCurrent);
        notifyContentProgressChanged({
          sourceType: "audiobook",
          contentId: item.bookId,
          status: "progress",
          origin: "mobile",
        });
      })
      .catch((error) => {
        reportMobileActionFailure(error, {
          operation: "audiobook.progress.native_owner",
          severity: "warning",
        });
      });
  }

  private startIosCheckpointTimer() {
    this.stopIosCheckpointTimer();
    this.iosCheckpointTimer = setInterval(() => {
      if (this.state.isAudioPlaying) void this.checkpoint();
    }, IOS_CHECKPOINT_INTERVAL_MS);
  }

  private stopIosCheckpointTimer() {
    if (!this.iosCheckpointTimer) return;
    clearInterval(this.iosCheckpointTimer);
    this.iosCheckpointTimer = null;
  }

  private currentItem() {
    return this.queue[this.currentIndex] ?? null;
  }

  private isCurrent(generation: number, lease: MobileAudioOwnershipLease) {
    return (
      generation === this.commandGeneration &&
      lease.isCurrent() &&
      this.runtimeCurrent?.() !== false
    );
  }

  private publishForItem(
    item: AudiobookPlaybackQueueItem,
    patch: Partial<AudiobookPlaybackState>,
  ) {
    this.publish({
      ...this.state,
      activeBookId: item.bookId,
      artworkUrl: item.artworkUrl || null,
      bookTitle: item.bookTitle,
      currentTrackId: item.trackId,
      currentTrackIndex: item.trackIndex,
      currentTrackTitle: item.title,
      ...patch,
    });
  }

  private patch(patch: Partial<AudiobookPlaybackState>) {
    this.publish({ ...this.state, ...patch });
  }

  private publish(next: AudiobookPlaybackState) {
    if (Object.is(next, this.state)) return;
    this.state = next;
    for (const listener of this.listeners) listener();
  }
}

export const audiobookPlaybackService = new AudiobookPlaybackService();
