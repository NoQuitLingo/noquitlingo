import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { authService } from "@noquitlingo/api";
import { getAudiobookChapterMediaAccess } from "../api/audiobook";
import type {
  AudiobookBook,
  AudiobookChapter,
  AudiobookContentOrigin,
} from "@noquitlingo/api";
import { notifyContentProgressChanged } from "@noquitlingo/shared";

import {
  getAudiobookDownload,
  getAudiobookOfflinePlaybackUrl,
  getLocalAudiobookProgress,
} from "../utils/audiobookDownloads";
import { resolveBackendResourceUrl } from "../utils/mediaUrl";
import { reportWebActionFailure } from "../utils/actionFailureReporting";
import {
  stageAudiobookProgress,
  syncLocalAudiobookProgress,
} from "../utils/audiobookProgressPersistence";
import {
  webAudioOwnership,
  type WebAudioOwnershipLease,
} from "../services/WebAudioOwnership";
import { claimAudioWithActivity } from "../telemetry/claimAudioWithActivity";
import { webUsageActivity } from "../telemetry/invitationActivity";

const CHECKPOINT_INTERVAL_MS = 5_000;
const CLIP_END_EPSILON_SECONDS = 0.2;
const AUDIOBOOK_SPEED_KEY = "audiobook_playback_rate_v1";
const SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2] as const;

export type AudiobookPlaybackErrorCode =
  | "source_unavailable"
  | "playback_failed"
  | "next_chapter_offline"
  | "insecure_audio_source";

export interface AudiobookPlaybackSnapshot {
  book: AudiobookBook | null;
  chapter: AudiobookChapter | null;
  contentOrigin: AudiobookContentOrigin;
  durationSeconds: number;
  errorCode: AudiobookPlaybackErrorCode | null;
  isLoading: boolean;
  isPlaying: boolean;
  isReady: boolean;
  playbackRate: number;
  positionSeconds: number;
}

interface PlayChapterOptions {
  contentOrigin: AudiobookContentOrigin;
  startPositionSeconds?: number;
}

interface AudiobookPlaybackContextValue extends AudiobookPlaybackSnapshot {
  pause: () => void;
  pauseForIntensive: () => Promise<boolean>;
  playChapter: (
    book: AudiobookBook,
    chapter: AudiobookChapter,
    options: PlayChapterOptions,
  ) => Promise<void>;
  playNext: () => Promise<void>;
  playPrevious: () => Promise<void>;
  replaceBook: (book: AudiobookBook, origin: AudiobookContentOrigin) => void;
  resume: () => Promise<void>;
  retry: () => Promise<void>;
  seek: (seconds: number) => void;
  setPlaybackRate: (rate: number) => void;
  skip: (seconds: number) => void;
  stop: () => void;
  toggle: () => void;
}

interface ActiveSelection {
  book: AudiobookBook;
  chapter: AudiobookChapter;
  contentOrigin: AudiobookContentOrigin;
  mediaRevision: string | null;
  ownerScope: string;
  positionInitialized: boolean;
}

interface ActiveSource {
  expiresAt: number | null;
  objectUrl: string | null;
  offline: boolean;
  nextTrackId?: string | null;
  url: string;
}

const initialRate = () => {
  if (typeof localStorage === "undefined") return 1;
  let seed = 1;
  try {
    const settings = JSON.parse(
      localStorage.getItem("user_settings") || "{}",
    ) as { podcastSpeed?: unknown };
    const podcastRate = Number(settings.podcastSpeed);
    if (SPEEDS.includes(podcastRate as (typeof SPEEDS)[number])) {
      seed = podcastRate;
    }
  } catch {
    // A malformed unrelated settings snapshot must not block playback.
  }
  const saved = Number(localStorage.getItem(AUDIOBOOK_SPEED_KEY) ?? seed);
  return SPEEDS.includes(saved as (typeof SPEEDS)[number]) ? saved : seed;
};

const INITIAL_SNAPSHOT: AudiobookPlaybackSnapshot = {
  book: null,
  chapter: null,
  contentOrigin: "remote",
  durationSeconds: 0,
  errorCode: null,
  isLoading: false,
  isPlaying: false,
  isReady: false,
  playbackRate: 1,
  positionSeconds: 0,
};

const AudiobookPlaybackContext =
  createContext<AudiobookPlaybackContextValue | null>(null);

function chapterStart(chapter: AudiobookChapter): number {
  return Math.max(0, chapter.start_time_seconds ?? 0);
}

function chapterDuration(
  chapter: AudiobookChapter,
  nativeDuration: number,
): number {
  const start = chapterStart(chapter);
  const end = chapter.end_time_seconds;
  if (typeof end === "number" && Number.isFinite(end) && end > start) {
    return end - start;
  }
  if (
    typeof chapter.duration_seconds === "number" &&
    Number.isFinite(chapter.duration_seconds) &&
    chapter.duration_seconds > 0
  ) {
    return chapter.duration_seconds;
  }
  return Number.isFinite(nativeDuration) && nativeDuration > start
    ? nativeDuration - start
    : 0;
}

function orderedAvailableChapters(book: AudiobookBook) {
  return [...book.chapters]
    .filter((chapter) => chapter.availability === "available")
    .sort((left, right) => left.display_order - right.display_order);
}

function boundedPosition(position: number, duration: number): number {
  const safe = Number.isFinite(position) ? Math.max(0, position) : 0;
  return duration > 0 ? Math.min(safe, duration) : safe;
}

export function AudiobookPlaybackProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [snapshot, setSnapshot] = useState<AudiobookPlaybackSnapshot>(() => ({
    ...INITIAL_SNAPSHOT,
    playbackRate: initialRate(),
  }));
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const selectionRef = useRef<ActiveSelection | null>(null);
  const sourceRef = useRef<ActiveSource | null>(null);
  const ownershipRef = useRef<WebAudioOwnershipLease | null>(null);
  const learningAttemptRef = useRef<ReturnType<
    typeof webUsageActivity.beginAttempt
  > | null>(null);
  useEffect(
    () => () => {
      learningAttemptRef.current?.dispose();
      learningAttemptRef.current = null;
    },
    [],
  );
  const audioOwner = useSyncExternalStore(
    webAudioOwnership.subscribe,
    webAudioOwnership.getSnapshot,
  );
  const commandGenerationRef = useRef(0);
  const transitionInFlightRef = useRef(false);
  const suppressPauseCheckpointRef = useRef(false);
  const progressWriteRef = useRef<Promise<void>>(Promise.resolve());
  const lastCheckpointRef = useRef<{
    key: string;
    staged: ReturnType<typeof stageAudiobookProgress>;
  } | null>(null);
  const snapshotRef = useRef(snapshot);
  useEffect(() => {
    snapshotRef.current = snapshot;
  }, [snapshot]);

  const patch = useCallback((next: Partial<AudiobookPlaybackSnapshot>) => {
    setSnapshot((current) => ({ ...current, ...next }));
  }, []);

  const revokeObjectUrl = useCallback(() => {
    const source = sourceRef.current;
    if (source?.objectUrl?.startsWith("blob:")) {
      URL.revokeObjectURL(source.objectUrl);
    }
    sourceRef.current = null;
  }, []);

  const enqueueProgressSync = useCallback(
    (sync: () => Promise<void>, operation: string) => {
      progressWriteRef.current = progressWriteRef.current
        .then(sync)
        .catch((error) => {
          reportWebActionFailure(error, { operation, severity: "warning" });
        });
    },
    [],
  );

  const checkpoint = useCallback(
    (isFinished = false) => {
      const selection = selectionRef.current;
      const audio = audioRef.current;
      if (!selection?.positionInitialized || !audio) return;
      if (authService.getSessionScope() !== selection.ownerScope) return;
      if (selection.book.source_kind === "rss" && !selection.mediaRevision) {
        return;
      }
      const duration = chapterDuration(selection.chapter, audio.duration || 0);
      const position = isFinished
        ? duration
        : boundedPosition(
            (audio.currentTime || 0) - chapterStart(selection.chapter),
            duration,
          );
      const finished =
        isFinished || (duration > 0 && position >= duration - 0.5);
      const checkpointKey = `${selection.book.id}\u0000${selection.chapter.track_id}\u0000${position.toFixed(3)}\u0000${duration.toFixed(3)}\u0000${finished}`;
      const previous = lastCheckpointRef.current;
      if (previous?.key === checkpointKey) return previous.staged;

      const runtimeIsCurrent = authService.captureRuntimeGuard();
      const staged = stageAudiobookProgress({
        ownerScope: selection.ownerScope,
        snapshot: {
          bookId: selection.book.id,
          origin: selection.contentOrigin,
          trackIndex: selection.chapter.track_index,
          trackId: selection.chapter.track_id,
          mediaRevision: selection.mediaRevision,
          positionSeconds: position,
          durationSeconds: duration,
          isFinished: finished,
          lastMode: "listen",
        },
      });
      lastCheckpointRef.current = { key: checkpointKey, staged };
      void staged
        .then(() => {
          if (
            runtimeIsCurrent() &&
            authService.getSessionScope() === selection.ownerScope
          ) {
            notifyContentProgressChanged({
              sourceType: "audiobook",
              contentId: selection.book.id,
              status: "progress",
              origin: "web",
            });
          }
        })
        .catch((error) => {
          if (lastCheckpointRef.current?.staged === staged)
            lastCheckpointRef.current = null;
          reportWebActionFailure(error, {
            operation: "audiobook.progress.stage",
            severity: "warning",
          });
        });
      enqueueProgressSync(async () => {
        const local = await staged;
        if (
          runtimeIsCurrent() &&
          authService.getSessionScope() === selection.ownerScope
        )
          await syncLocalAudiobookProgress(local, runtimeIsCurrent);
      }, "audiobook.progress.sync");
      return staged;
    },
    [enqueueProgressSync],
  );

  const suspendOwnedPlayback = useCallback(() => {
    const audio = audioRef.current;
    if (audio && !audio.paused) audio.pause();
    checkpoint(false);
    ownershipRef.current = null;
    patch({ isLoading: false, isPlaying: false });
  }, [checkpoint, patch]);

  const claimOwnership = useCallback(() => {
    const lease = claimAudioWithActivity({
      audio: audioRef.current,
      kind: "audiobook-normal",
      ownerId: "audiobook-normal",
      stop: suspendOwnedPlayback,
    });
    ownershipRef.current = lease;
    return lease;
  }, [suspendOwnedPlayback]);

  const resolveSource = useCallback(
    async (
      book: AudiobookBook,
      chapter: AudiobookChapter,
      contentOrigin: AudiobookContentOrigin,
      signal: AbortSignal,
    ) => {
      const local =
        contentOrigin === "local"
          ? null
          : await getAudiobookDownload(book.id, chapter.track_id);
      if (local) {
        const url = await getAudiobookOfflinePlaybackUrl(local);
        if (!url) throw new Error("offline_audiobook_missing");
        return {
          mediaRevision: local.mediaRevision,
          source: {
            expiresAt: null,
            objectUrl: url.startsWith("blob:") ? url : null,
            offline: true,
            nextTrackId: local.nextTrackId,
            url,
          } satisfies ActiveSource,
        };
      }
      const access = await getAudiobookChapterMediaAccess(
        book,
        chapter,
        contentOrigin,
        { signal },
      );
      // Retained audio was resolved first. Don't let the browser auto-upgrade
      // or attempt to play a publisher's unsupported HTTP enclosure.
      if (
        (book.source_kind === "rss" || book.id.startsWith("rss-")) &&
        /^http:/i.test(access.audio_url.trimStart())
      )
        return null;
      const mediaRevision =
        "source_revision" in access &&
        typeof access.source_revision === "string"
          ? access.source_revision
          : null;
      return {
        mediaRevision,
        source: {
          expiresAt:
            typeof access.expires_in === "number"
              ? Date.now() + Math.max(0, access.expires_in - 30) * 1_000
              : null,
          objectUrl: null,
          offline: false,
          url: resolveBackendResourceUrl(access.audio_url, {
            accessTokenFallback: "never",
          }),
        } satisfies ActiveSource,
      };
    },
    [],
  );

  const loadResolvedSource = useCallback(
    async (
      source: ActiveSource,
      chapter: AudiobookChapter,
      startPositionSeconds: number,
      generation: number,
      lease: WebAudioOwnershipLease,
    ) => {
      const audio = audioRef.current;
      if (!audio) throw new Error("audiobook_audio_unavailable");
      sourceRef.current = source;
      audio.src = source.url;
      audio.preload = "auto";
      audio.playbackRate = snapshotRef.current.playbackRate;
      audio.load();

      await new Promise<void>((resolve, reject) => {
        const loaded = () => {
          cleanup();
          resolve();
        };
        const failed = () => {
          cleanup();
          reject(new Error("audiobook_audio_load_failed"));
        };
        const cleanup = () => {
          audio.removeEventListener("loadedmetadata", loaded);
          audio.removeEventListener("error", failed);
        };
        audio.addEventListener("loadedmetadata", loaded, { once: true });
        audio.addEventListener("error", failed, { once: true });
      });
      const selection = selectionRef.current;
      if (
        !selection ||
        generation !== commandGenerationRef.current ||
        !lease.isCurrent()
      )
        return;
      const duration = chapterDuration(chapter, audio.duration || 0);
      const relative = boundedPosition(startPositionSeconds, duration);
      audio.currentTime = chapterStart(chapter) + relative;
      selection.positionInitialized = true;
      patch({
        durationSeconds: duration,
        isLoading: false,
        isReady: true,
        positionSeconds: relative,
      });
      await audio.play();
    },
    [patch],
  );

  const playChapter = useCallback(
    async (
      book: AudiobookBook,
      chapter: AudiobookChapter,
      options: PlayChapterOptions,
    ) => {
      if (chapter.availability !== "available") return;
      const ownerScope = authService.getSessionScope();
      if (!ownerScope) {
        patch({ errorCode: "source_unavailable" });
        return;
      }
      const generation = ++commandGenerationRef.current;
      const runtimeIsCurrent = authService.captureRuntimeGuard();
      learningAttemptRef.current?.dispose();
      learningAttemptRef.current = webUsageActivity.beginAttempt(
        "audiobook",
        authService.captureLocalAdmissionGuard(),
      );
      const lease = claimOwnership();
      const audio = audioRef.current;
      if (!audio) {
        lease.release();
        patch({ errorCode: "source_unavailable" });
        return;
      }

      checkpoint(false);
      suppressPauseCheckpointRef.current = true;
      audio.pause();
      suppressPauseCheckpointRef.current = false;
      revokeObjectUrl();
      transitionInFlightRef.current = false;
      lastCheckpointRef.current = null;
      selectionRef.current = {
        book,
        chapter,
        contentOrigin: options.contentOrigin,
        mediaRevision: chapter.media_revision,
        ownerScope,
        positionInitialized: false,
      };
      patch({
        book,
        chapter,
        contentOrigin: options.contentOrigin,
        durationSeconds: Math.max(0, chapter.duration_seconds ?? 0),
        errorCode: null,
        isLoading: true,
        isPlaying: false,
        isReady: false,
        positionSeconds: Math.max(0, options.startPositionSeconds ?? 0),
      });

      const controller = new AbortController();
      try {
        const resolved = await resolveSource(
          book,
          chapter,
          options.contentOrigin,
          controller.signal,
        );
        if (
          generation !== commandGenerationRef.current ||
          !lease.isCurrent() ||
          !runtimeIsCurrent() ||
          authService.getSessionScope() !== ownerScope
        ) {
          if (resolved?.source.objectUrl?.startsWith("blob:")) {
            URL.revokeObjectURL(resolved.source.objectUrl);
          }
          return;
        }
        if (!resolved) {
          if (audio.hasAttribute("src")) {
            audio.removeAttribute("src");
            audio.load();
          }
          patch({ errorCode: "insecure_audio_source", isLoading: false });
          return;
        }
        const selection = selectionRef.current;
        if (selection) selection.mediaRevision = resolved.mediaRevision;
        await loadResolvedSource(
          resolved.source,
          chapter,
          Math.max(0, options.startPositionSeconds ?? 0),
          generation,
          lease,
        );
      } catch (error) {
        if (
          generation !== commandGenerationRef.current ||
          !runtimeIsCurrent()
        ) {
          return;
        }
        reportWebActionFailure(error, {
          operation: "audiobook.playback.start",
        });
        patch({
          errorCode: "playback_failed",
          isLoading: false,
          isPlaying: false,
          isReady: false,
        });
      }
    },
    [
      checkpoint,
      claimOwnership,
      loadResolvedSource,
      patch,
      resolveSource,
      revokeObjectUrl,
    ],
  );

  const playAdjacent = useCallback(
    async (direction: -1 | 1) => {
      const selection = selectionRef.current;
      if (!selection || transitionInFlightRef.current) return;
      const chapters = orderedAvailableChapters(selection.book);
      const index = chapters.findIndex(
        (chapter) => chapter.track_id === selection.chapter.track_id,
      );
      const next = chapters[index + direction];
      const expectedNext = sourceRef.current?.nextTrackId;
      if (direction > 0 && expectedNext && expectedNext !== next?.track_id) {
        audioRef.current?.pause();
        patch({
          errorCode: "next_chapter_offline",
          isLoading: false,
          isPlaying: false,
        });
        return;
      }
      if (!next) {
        if (direction > 0) checkpoint(true);
        audioRef.current?.pause();
        patch({ isLoading: false, isPlaying: false });
        return;
      }
      transitionInFlightRef.current = true;
      try {
        if (
          direction > 0 &&
          typeof navigator !== "undefined" &&
          !navigator.onLine
        ) {
          const retained = await getAudiobookDownload(
            selection.book.id,
            next.track_id,
            selection.ownerScope,
          );
          if (!retained) {
            audioRef.current?.pause();
            patch({
              errorCode: "next_chapter_offline",
              isLoading: false,
              isPlaying: false,
            });
            return;
          }
        }
        checkpoint(direction > 0);
        await playChapter(selection.book, next, {
          contentOrigin: selection.contentOrigin,
          startPositionSeconds: 0,
        });
      } finally {
        transitionInFlightRef.current = false;
      }
    },
    [checkpoint, patch, playChapter],
  );

  const pause = useCallback(() => {
    audioRef.current?.pause();
  }, []);

  const pauseForIntensive = useCallback(async () => {
    const selection = selectionRef.current;
    const audio = audioRef.current;
    const owner = webAudioOwnership.getSnapshot();
    if (
      !selection ||
      !audio ||
      owner.kind !== "audiobook-normal" ||
      authService.getSessionScope() !== selection.ownerScope
    )
      return false;
    const runtimeCurrent = authService.captureRuntimeGuard();
    const isCurrent = () =>
      runtimeCurrent() &&
      authService.getSessionScope() === selection.ownerScope &&
      selectionRef.current === selection &&
      webAudioOwnership.getSnapshot() === owner;
    try {
      audio.pause();
      // Wait for the local bookmark, including an identical in-flight pause
      // checkpoint. Delivery to the server is deliberately independent.
      await checkpoint(false);
    } catch (error) {
      if (!isCurrent()) return false;
      throw error;
    }
    return isCurrent();
  }, [checkpoint]);

  const resume = useCallback(async () => {
    const selection = selectionRef.current;
    const audio = audioRef.current;
    if (!selection || !audio) return;
    const source = sourceRef.current;
    if (!source) return;
    if (
      !source.offline &&
      source.expiresAt !== null &&
      source.expiresAt <= Date.now()
    ) {
      await playChapter(selection.book, selection.chapter, {
        contentOrigin: selection.contentOrigin,
        startPositionSeconds: snapshotRef.current.positionSeconds,
      });
      return;
    }
    const lease = claimOwnership();
    try {
      await audio.play();
      if (sourceRef.current === source && !lease.isCurrent()) audio.pause();
    } catch (error) {
      if (!lease.isCurrent() || sourceRef.current !== source) return;
      reportWebActionFailure(error, { operation: "audiobook.playback.resume" });
      patch({ errorCode: "playback_failed", isPlaying: false });
    }
  }, [claimOwnership, patch, playChapter]);

  const seek = useCallback(
    (seconds: number) => {
      const audio = audioRef.current;
      const selection = selectionRef.current;
      if (!audio || !selection || !sourceRef.current) return;
      const duration = chapterDuration(selection.chapter, audio.duration || 0);
      const relative = boundedPosition(seconds, duration);
      audio.currentTime = chapterStart(selection.chapter) + relative;
      patch({ positionSeconds: relative });
      checkpoint(false);
    },
    [checkpoint, patch],
  );

  const skip = useCallback(
    (seconds: number) => seek(snapshotRef.current.positionSeconds + seconds),
    [seek],
  );

  const setPlaybackRate = useCallback(
    (rate: number) => {
      const next = Math.max(
        0.75,
        Math.min(2, Number.isFinite(rate) ? rate : 1),
      );
      if (audioRef.current) audioRef.current.playbackRate = next;
      localStorage.setItem(AUDIOBOOK_SPEED_KEY, String(next));
      patch({ playbackRate: next });
    },
    [patch],
  );

  const stop = useCallback(() => {
    learningAttemptRef.current?.dispose();
    learningAttemptRef.current = null;
    ++commandGenerationRef.current;
    checkpoint(false);
    ownershipRef.current?.release();
    ownershipRef.current = null;
    const audio = audioRef.current;
    if (audio) {
      suppressPauseCheckpointRef.current = true;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
      suppressPauseCheckpointRef.current = false;
    }
    revokeObjectUrl();
    selectionRef.current = null;
    transitionInFlightRef.current = false;
    lastCheckpointRef.current = null;
    setSnapshot((current) => ({
      ...INITIAL_SNAPSHOT,
      playbackRate: current.playbackRate,
    }));
  }, [checkpoint, revokeObjectUrl]);

  const retry = useCallback(async () => {
    const selection = selectionRef.current;
    if (!selection || snapshotRef.current.errorCode === "insecure_audio_source")
      return;
    await playChapter(selection.book, selection.chapter, {
      contentOrigin: selection.contentOrigin,
      startPositionSeconds: snapshotRef.current.positionSeconds,
    });
  }, [playChapter]);

  const replaceBook = useCallback(
    (book: AudiobookBook, origin: AudiobookContentOrigin) => {
      const selection = selectionRef.current;
      if (
        !selection ||
        selection.book.id !== book.id ||
        selection.contentOrigin !== origin
      )
        return;
      const chapter =
        book.chapters.find(
          (candidate) => candidate.track_id === selection.chapter.track_id,
        ) ?? selection.chapter;
      selection.book = book;
      selection.chapter = chapter;
      patch({ book, chapter });
    },
    [patch],
  );

  useEffect(() => {
    if (!snapshot.isPlaying) return;
    const timer = window.setInterval(
      () => checkpoint(false),
      CHECKPOINT_INTERVAL_MS,
    );
    return () => window.clearInterval(timer);
  }, [checkpoint, snapshot.isPlaying]);

  useEffect(() => {
    const reconnect = () => {
      const selection = selectionRef.current;
      if (!selection || selection.ownerScope !== authService.getSessionScope())
        return;
      const {
        ownerScope,
        book: { id: bookId },
        contentOrigin,
      } = selection;
      const runtimeIsCurrent = authService.captureRuntimeGuard();
      const isCurrent = () => {
        const active = selectionRef.current;
        return (
          runtimeIsCurrent() &&
          authService.getSessionScope() === ownerScope &&
          active?.ownerScope === ownerScope &&
          active.book.id === bookId &&
          active.contentOrigin === contentOrigin
        );
      };
      enqueueProgressSync(async () => {
        if (!isCurrent()) return;
        const pending = await getLocalAudiobookProgress(
          bookId,
          contentOrigin,
          ownerScope,
        );
        if (pending?.pending && !pending.conflict && isCurrent())
          await syncLocalAudiobookProgress(pending, isCurrent);
      }, "audiobook.progress.reconnect");
    };
    window.addEventListener("online", reconnect);
    return () => window.removeEventListener("online", reconnect);
  }, [enqueueProgressSync]);

  useEffect(() => {
    const unsubscribe = authService.subscribeAccessToken(() => {
      const ownerScope = selectionRef.current?.ownerScope;
      if (ownerScope && authService.getSessionScope() !== ownerScope) stop();
    });
    return unsubscribe;
  }, [stop]);

  useEffect(() => {
    const mediaSession = navigator.mediaSession;
    if (!mediaSession || audioOwner.kind !== "audiobook-normal") return;
    const isOwner = () =>
      webAudioOwnership.getSnapshot().generation === audioOwner.generation;
    const safeHandler = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) => {
      if (!isOwner()) return;
      try {
        mediaSession.setActionHandler(
          action,
          handler
            ? (details) => {
                if (isOwner()) handler(details);
              }
            : null,
        );
      } catch {
        // Some browsers expose Media Session without every action.
      }
    };
    safeHandler("play", () => void resume());
    safeHandler("pause", pause);
    safeHandler("seekbackward", (details) => skip(-(details.seekOffset ?? 10)));
    safeHandler("seekforward", (details) => skip(details.seekOffset ?? 15));
    safeHandler("seekto", (details) => {
      if (typeof details.seekTime === "number") seek(details.seekTime);
    });
    safeHandler("nexttrack", () => void playAdjacent(1));
    safeHandler("previoustrack", () => void playAdjacent(-1));
    safeHandler("stop", stop);
    return () => {
      for (const action of [
        "play",
        "pause",
        "seekbackward",
        "seekforward",
        "seekto",
        "nexttrack",
        "previoustrack",
        "stop",
      ] as MediaSessionAction[]) {
        safeHandler(action, null);
      }
    };
  }, [audioOwner, pause, playAdjacent, resume, seek, skip, stop]);

  useEffect(() => {
    const mediaSession = navigator.mediaSession;
    const book = snapshot.book;
    const chapter = snapshot.chapter;
    if (
      !mediaSession ||
      !book ||
      !chapter ||
      audioOwner.kind !== "audiobook-normal"
    )
      return;
    mediaSession.metadata = new MediaMetadata({
      album: book.title,
      artist: book.author || undefined,
      title: chapter.title,
    });
    mediaSession.playbackState = snapshot.isPlaying ? "playing" : "paused";
    if (
      snapshot.durationSeconds > 0 &&
      snapshot.positionSeconds <= snapshot.durationSeconds
    ) {
      try {
        mediaSession.setPositionState({
          duration: snapshot.durationSeconds,
          playbackRate: snapshot.playbackRate,
          position: Math.max(
            0,
            Math.min(snapshot.positionSeconds, snapshot.durationSeconds),
          ),
        });
      } catch {
        // Position state is optional browser integration.
      }
    }
  }, [snapshot, audioOwner]);

  useEffect(
    () => () => {
      ++commandGenerationRef.current;
      checkpoint(false);
      ownershipRef.current?.release();
      audioRef.current?.pause();
      revokeObjectUrl();
    },
    [checkpoint, revokeObjectUrl],
  );

  const value = useMemo<AudiobookPlaybackContextValue>(
    () => ({
      ...snapshot,
      pause,
      pauseForIntensive,
      playChapter,
      playNext: () => playAdjacent(1),
      playPrevious: () => playAdjacent(-1),
      replaceBook,
      resume,
      retry,
      seek,
      setPlaybackRate,
      skip,
      stop,
      toggle: () => {
        if (snapshotRef.current.isPlaying) pause();
        else void resume();
      },
    }),
    [
      pause,
      pauseForIntensive,
      playAdjacent,
      playChapter,
      replaceBook,
      resume,
      retry,
      seek,
      setPlaybackRate,
      skip,
      snapshot,
      stop,
    ],
  );

  return (
    <AudiobookPlaybackContext.Provider value={value}>
      {children}
      <audio
        ref={audioRef}
        data-testid="app-audiobook-audio"
        onCanPlay={() => {
          if (sourceRef.current) patch({ isLoading: false, isReady: true });
        }}
        onDurationChange={(event) => {
          const selection = selectionRef.current;
          if (!selection || !sourceRef.current) return;
          patch({
            durationSeconds: chapterDuration(
              selection.chapter,
              event.currentTarget.duration || 0,
            ),
          });
        }}
        onEnded={() => {
          if (sourceRef.current) void playAdjacent(1);
        }}
        onError={() => {
          if (!selectionRef.current || !sourceRef.current) return;
          patch({
            errorCode: "playback_failed",
            isLoading: false,
            isPlaying: false,
          });
        }}
        onPause={() => {
          if (!sourceRef.current) return;
          patch({ isLoading: false, isPlaying: false });
          if (!suppressPauseCheckpointRef.current) checkpoint(false);
        }}
        onPlay={() => {
          if (sourceRef.current) patch({ errorCode: null, isPlaying: true });
        }}
        onPlaying={() => {
          if (sourceRef.current) patch({ isLoading: false, isPlaying: true });
        }}
        onTimeUpdate={(event) => {
          const selection = selectionRef.current;
          if (!selection || !sourceRef.current) return;
          const duration = chapterDuration(
            selection.chapter,
            event.currentTarget.duration || 0,
          );
          const relative = boundedPosition(
            event.currentTarget.currentTime - chapterStart(selection.chapter),
            duration,
          );
          patch({ durationSeconds: duration, positionSeconds: relative });
          const end = selection.chapter.end_time_seconds;
          if (
            typeof end === "number" &&
            end > chapterStart(selection.chapter) &&
            event.currentTarget.currentTime >= end - CLIP_END_EPSILON_SECONDS &&
            !transitionInFlightRef.current
          ) {
            void playAdjacent(1);
          }
        }}
        onWaiting={() => {
          if (sourceRef.current) patch({ isLoading: true });
        }}
      />
    </AudiobookPlaybackContext.Provider>
  );
}

export function useAudiobookPlayback(): AudiobookPlaybackContextValue {
  const value = useContext(AudiobookPlaybackContext);
  if (!value) {
    throw new Error(
      "useAudiobookPlayback must be used within AudiobookPlaybackProvider",
    );
  }
  return value;
}
