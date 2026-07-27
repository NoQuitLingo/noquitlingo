/**
 * Podcast Context.
 * Manages global audio playback state and background downloads.
 */

/* eslint-disable react-refresh/only-export-components */

import {
  type ReactNode,
  createContext,
  useContext,
  useState,
  useRef,
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import { useGlobalState } from "./GlobalContext";
import { useOptionalDesktopRuntime } from "./DesktopRuntimeContext";
import * as podcastApi from "../api/podcast";
import { getContentPlayerBundle } from "../api/contentPlayer";
import { useToast } from "../components/ui";
import {
  savePositionLocal,
  getLocalPosition,
  getLatestPosition,
} from "../utils/localProgress";
import { isDesktopRuntime } from "../utils/desktopBridge";
import {
  canUseRealtimeCaptionsForPodcastAudio,
  resolvePodcastAudioSource,
  type PodcastAudioUrlSource,
} from "../views/player/podcastAudioSource";
import {
  usePodcastDownloadManager,
  type DownloadItemState,
  type StorageInfo,
} from "./podcast/usePodcastDownloadManager";
import { trackEvent } from "../utils/analyticsTracker";
import { buildPodcastPlayPauseEvent } from "../utils/podcastAnalytics";
import { notifyContentProgressChanged } from "@lumoralingo/shared";
import { resolveWsUrl } from "../utils/backendEndpoint";
import {
  appendRealtimeCaptionProvider,
  appendRealtimeCaptionProxyUpstreamUrl,
  REALTIME_CAPTION_PROXY_WS_PATH,
} from "../utils/voxtralRealtime";
import {
  shouldAttemptAutoResume,
  shouldMarkResumePendingOnPause,
} from "./podcast/playbackRecovery";
import { PodcastSessionTracker } from "./podcast/PodcastSessionTracker";
import { PodcastRealtimeCaptionController } from "./podcast/PodcastRealtimeCaptionController";
import {
  createInitialLiveCaptionState,
  reduceLiveCaptionState,
  type LiveCaptionState,
} from "./podcast/realtimeCaptionState";
import {
  extractPreparedCaptionSegments,
  getPreparedCaptionDisplay,
  hasPreparedCaptionCoverageAtTime,
  type PreparedCaptionSegment,
} from "./podcast/preparedCaptionSync";
import { applyTemporaryPageIcons } from "../utils/pageIcon";
import { useAuth } from "./AuthContext";
import { resolveListCoverImageUrl } from "../utils/coverResource";
import { buildGlobalMediaLearningContextSurface } from "../learningContext/buildGlobalMediaLearningContextSurface";
import { useLearningContextSource } from "../utils/learningContext";

interface PodcastEpisode {
  id: number;
  title: string;
  audio_url: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
  file_size?: number;
  position_seconds?: number;
  duration_seconds?: number;
  is_finished?: boolean;
  transcript_status?: string;
}

interface PreparedCaptionSession {
  episodeId: number;
  segments: PreparedCaptionSegment[];
}

interface PodcastFeed {
  id: number;
  title: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
}

interface PlaybackQueueItem {
  episode: PodcastEpisode;
  feed: PodcastFeed;
}

type PodcastPlaybackContext =
  | { mode: "single"; sourceName?: string }
  | {
      mode: "channel";
      feedId: number;
      feedTitle?: string;
      sourceName?: string;
      sourceOrder?: podcastApi.PodcastPlaybackSourceOrder;
    }
  | {
      mode: "playlist";
      playlistId: string;
      playlistName?: string;
      sourceName?: string;
      sourceOrder?: podcastApi.PodcastPlaybackSourceOrder;
    };

interface PodcastContextValue {
  currentEpisode: PodcastEpisode | null;
  currentFeed: PodcastFeed | null;
  currentPlaybackQueue: PlaybackQueueItem[] | null;
  currentPlaybackQueueIndex: number;
  currentPlaybackContext: PodcastPlaybackContext;
  playbackErrorEpisodeId: number | null;
  isPlaying: boolean;
  isLoading: boolean;
  playbackRate: number;
  downloadState: Record<number, DownloadItemState>;
  offlineEpisodes: Set<number>;
  storageInfo: StorageInfo | null;
  finishedEpisodes: Set<number>;
  liveCaptions: LiveCaptionState;
  playEpisode: (
    episode: PodcastEpisode,
    feed: PodcastFeed,
    startPosition?: number | null,
    queue?: PlaybackQueueItem[] | null,
    playbackContext?: PodcastPlaybackContext,
  ) => Promise<void>;
  pause: () => void;
  togglePlayPause: () => void;
  seek: (seconds: number) => void;
  skip: (seconds: number) => void;
  stop: () => Promise<void>;
  setPlaybackRate: (rate: number) => void;
  startDownload: (episode: PodcastEpisode) => Promise<void>;
  cancelDownload: (episodeId: number) => void;
  removeDownload: (episodeId: number, audioUrl: string) => Promise<boolean>;
  clearAllDownloads: () => Promise<boolean>;
  startLiveCaptions: () => Promise<void>;
  stopLiveCaptions: () => Promise<void>;
  clearLiveCaptions: () => void;
}

const PodcastContext = createContext<PodcastContextValue | undefined>(
  undefined,
);

interface PodcastPlaybackProgress {
  currentTime: number;
  duration: number;
}

interface PodcastPlaybackProgressStore {
  getSnapshot: () => PodcastPlaybackProgress;
  subscribe: (listener: () => void) => () => void;
  setCurrentTime: (currentTime: number) => void;
  setDuration: (duration: number) => void;
  reset: () => void;
}

const INITIAL_PODCAST_PLAYBACK_PROGRESS: PodcastPlaybackProgress = Object.freeze({
  currentTime: 0,
  duration: 0,
});

function createPodcastPlaybackProgressStore(): PodcastPlaybackProgressStore {
  let snapshot = INITIAL_PODCAST_PLAYBACK_PROGRESS;
  const listeners = new Set<() => void>();

  const publish = (nextSnapshot: PodcastPlaybackProgress) => {
    if (
      nextSnapshot.currentTime === snapshot.currentTime &&
      nextSnapshot.duration === snapshot.duration
    ) {
      return;
    }
    snapshot = nextSnapshot;
    listeners.forEach((listener) => listener());
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    setCurrentTime: (currentTime) => {
      const nextTime = Number.isFinite(currentTime) ? Math.max(0, currentTime) : 0;
      publish({ ...snapshot, currentTime: nextTime });
    },
    setDuration: (duration) => {
      const nextDuration = Number.isFinite(duration) ? Math.max(0, duration) : 0;
      publish({ ...snapshot, duration: nextDuration });
    },
    reset: () => publish(INITIAL_PODCAST_PLAYBACK_PROGRESS),
  };
}

const PodcastPlaybackProgressContext =
  createContext<PodcastPlaybackProgressStore | null>(null);

const MISSING_PODCAST_PLAYBACK_PROGRESS_STORE: PodcastPlaybackProgressStore = {
  getSnapshot: () => INITIAL_PODCAST_PLAYBACK_PROGRESS,
  subscribe: () => () => undefined,
  setCurrentTime: () => undefined,
  setDuration: () => undefined,
  reset: () => undefined,
};

export function usePodcastPlaybackProgress(): PodcastPlaybackProgress {
  const context = useContext(PodcastPlaybackProgressContext);
  const store = context ?? MISSING_PODCAST_PLAYBACK_PROGRESS_STORE;
  const snapshot = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  if (!context) {
    throw new Error(
      "usePodcastPlaybackProgress must be used within PodcastProvider",
    );
  }
  return snapshot;
}

interface PodcastPlaybackSideEffectsProps {
  currentEpisode: PodcastEpisode | null;
  currentFeed: PodcastFeed | null;
  isPlaying: boolean;
  playbackRate: number;
  liveCaptions: LiveCaptionState;
}

function PodcastPlaybackSideEffects({
  currentEpisode,
  currentFeed,
  isPlaying,
  playbackRate,
  liveCaptions,
}: PodcastPlaybackSideEffectsProps) {
  const { currentTime, duration } = usePodcastPlaybackProgress();
  const roundedLearningContextPositionSec = Math.floor(
    Math.max(0, Number(currentTime || 0)),
  );
  const globalMediaLearningContextSurface = useMemo(
    () =>
      buildGlobalMediaLearningContextSurface({
        currentEpisode,
        currentFeed,
        playback: {
          isPlaying,
          positionSec: roundedLearningContextPositionSec,
          durationSec: Math.max(0, Number(duration || 0)),
          playbackRate,
        },
        liveCaptions,
      }),
    [
      currentEpisode,
      currentFeed,
      duration,
      isPlaying,
      liveCaptions,
      playbackRate,
      roundedLearningContextPositionSec,
    ],
  );
  const globalMediaLearningContextSignature = useMemo(
    () =>
      [
        currentEpisode?.id ?? "",
        isPlaying ? "playing" : "paused",
        roundedLearningContextPositionSec,
        playbackRate,
        liveCaptions.partialText,
        liveCaptions.recentSegments.join("|"),
      ].join(":"),
    [
      currentEpisode?.id,
      isPlaying,
      liveCaptions.partialText,
      liveCaptions.recentSegments,
      playbackRate,
      roundedLearningContextPositionSec,
    ],
  );

  useLearningContextSource(
    "web:podcast-provider",
    globalMediaLearningContextSurface
      ? {
          surface: globalMediaLearningContextSurface,
          role: "companion",
          attention: isPlaying ? "background" : "stale",
          signature: globalMediaLearningContextSignature,
        }
      : null,
  );

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    const mediaSession = navigator.mediaSession;
    if (!currentEpisode || !duration || duration <= 0 || !isFinite(duration)) {
      return;
    }
    try {
      mediaSession.setPositionState({
        duration,
        playbackRate,
        position: Math.max(0, Math.min(duration, currentTime || 0)),
      });
    } catch {
      // Ignore browsers that don't support setPositionState.
    }
  }, [currentEpisode, currentTime, duration, playbackRate]);

  return null;
}

const CURRENT_TIME_STATE_UPDATE_INTERVAL_MS = 250;
const PREPARED_CAPTION_SYNC_INTERVAL_MS = 200;

function getMonotonicNowMs() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function PodcastProvider({ children }: { children: ReactNode }) {
  const { addToast } = useToast();
  const { user, isAuthenticated, loading: authLoading } = useAuth();
  const {
    state: { settings },
    actions: { updateSetting },
  } = useGlobalState();
  const desktopRuntime = isDesktopRuntime();
  const desktopRuntimeState = useOptionalDesktopRuntime();
  const localOnlyMode =
    desktopRuntime && desktopRuntimeState?.desktopRuntimeMode === "local-only";

  // Current track info
  const [currentEpisode, setCurrentEpisode] = useState<PodcastEpisode | null>(
    null,
  );
  const [currentFeed, setCurrentFeed] = useState<PodcastFeed | null>(null);
  const [playbackErrorEpisodeId, setPlaybackErrorEpisodeId] = useState<
    number | null
  >(null);

  // Playback state
  const [isPlaying, setIsPlaying] = useState(false);
  const playbackProgressStoreRef = useRef<PodcastPlaybackProgressStore | null>(
    null,
  );
  if (!playbackProgressStoreRef.current) {
    playbackProgressStoreRef.current = createPodcastPlaybackProgressStore();
  }
  const playbackProgressStore = playbackProgressStoreRef.current;
  const lastPlaybackCurrentTimeStateUpdateMsRef = useRef(
    Number.NEGATIVE_INFINITY,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [playbackRate, setPlaybackRateState] = useState(
    settings.podcastSpeed || 1,
  );
  const [liveCaptions, setLiveCaptions] = useState(
    createInitialLiveCaptionState,
  );
  const realtimeCaptionControllerRef =
    useRef<PodcastRealtimeCaptionController | null>(null);
  const preparedCaptionSessionRef = useRef<PreparedCaptionSession | null>(null);
  const preparedCaptionCacheRef = useRef<PreparedCaptionSession | null>(null);
  const preparedCaptionLoadAbortRef = useRef<AbortController | null>(null);
  const liveCaptionStartRequestIdRef = useRef(0);
  const liveCaptionStartingRef = useRef(false);
  const currentAudioSourceRef = useRef<PodcastAudioUrlSource | null>(null);
  const currentAudioUrlRef = useRef("");
  const ownedAudioObjectUrlRef = useRef<string | null>(null);
  const audioSourceRequestIdRef = useRef(0);

  const revokeOwnedAudioObjectUrl = useCallback((objectUrl: string | null) => {
    if (!objectUrl) return;
    try {
      URL.revokeObjectURL(objectUrl);
    } catch (error) {
      console.warn("[Podcast] Failed to revoke audio object URL:", error);
    }
  }, []);

  const replaceOwnedAudioObjectUrl = useCallback(
    (nextObjectUrl: string | null) => {
      const previousObjectUrl = ownedAudioObjectUrlRef.current;
      if (previousObjectUrl && previousObjectUrl !== nextObjectUrl) {
        revokeOwnedAudioObjectUrl(previousObjectUrl);
      }
      ownedAudioObjectUrlRef.current = nextObjectUrl;
    },
    [revokeOwnedAudioObjectUrl],
  );

  const releaseOwnedAudioObjectUrl = useCallback(() => {
    replaceOwnedAudioObjectUrl(null);
  }, [replaceOwnedAudioObjectUrl]);

  // Update playback rate when settings change (in case changed from Settings page while playing)
  useEffect(() => {
    if (settings.podcastSpeed && settings.podcastSpeed !== playbackRate) {
      setPlaybackRateState(settings.podcastSpeed);
      if (audioRef.current) {
        audioRef.current.playbackRate = settings.podcastSpeed;
      }
    }
  }, [settings.podcastSpeed, playbackRate]);

  // Session tracking
  const [sessionId, setSessionId] = useState<number | null>(null);
  const activeListeningSinceRef = useRef<number | null>(null);
  const sessionTrackerRef = useRef<PodcastSessionTracker | null>(null);

  useEffect(() => {
    return () => {
      audioSourceRequestIdRef.current += 1;
      releaseOwnedAudioObjectUrl();
      sessionTrackerRef.current?.dispose();
      sessionTrackerRef.current = null;
      liveCaptionStartRequestIdRef.current += 1;
      liveCaptionStartingRef.current = false;
      preparedCaptionLoadAbortRef.current?.abort();
      preparedCaptionLoadAbortRef.current = null;
      preparedCaptionSessionRef.current = null;
      preparedCaptionCacheRef.current = null;
      void realtimeCaptionControllerRef.current?.dispose();
      realtimeCaptionControllerRef.current = null;
    };
  }, [releaseOwnedAudioObjectUrl]);

  // Refs for use in ended event (avoids stale closures)
  const currentEpisodeRef = useRef<PodcastEpisode | null>(null);
  const listenedSecondsRef = useRef(0);
  const isFinishingRef = useRef(false);
  const playbackRateRef = useRef(playbackRate);
  const finalizedEpisodeIdRef = useRef<number | null>(null);
  const intendedPlayingRef = useRef(false);
  const resumePendingRef = useRef(false);
  const userPauseInFlightRef = useRef(false);
  const finalizeEpisodePlaybackRef = useRef<
    ((reason: "ended" | "near-end") => Promise<boolean>) | null
  >(null);
  const playbackQueueRef = useRef<PlaybackQueueItem[] | null>(null);
  const playbackContextRef = useRef<PodcastPlaybackContext>({ mode: "single" });
  const queueIndexRef = useRef(-1);
  const [currentPlaybackQueue, setCurrentPlaybackQueue] = useState<
    PlaybackQueueItem[] | null
  >(null);
  const [currentPlaybackQueueIndex, setCurrentPlaybackQueueIndex] = useState(-1);
  const [currentPlaybackContext, setCurrentPlaybackContext] =
    useState<PodcastPlaybackContext>({ mode: "single" });
  const playNextInQueueRef = useRef<(() => Promise<void>) | null>(null);
  const pendingLoadedMetadataHandlerRef = useRef<(() => void) | null>(null);

  const clearPlaybackQueue = useCallback(() => {
    playbackQueueRef.current = null;
    queueIndexRef.current = -1;
    setCurrentPlaybackQueue(null);
    setCurrentPlaybackQueueIndex(-1);
  }, []);

  const {
    downloadState,
    offlineEpisodes,
    storageInfo,
    startDownload,
    cancelDownload,
    removeDownload,
    clearAllDownloads,
  } = usePodcastDownloadManager({
    desktopRuntime,
    authReady: !authLoading,
    scopeRefreshKey: isAuthenticated
      ? String(user?.id || user?.email || user?.username || "auth")
      : "anon",
    desktopContentDownloadDir: settings.desktopContentDownloadDir,
    useBackendAudioProxy: localOnlyMode
      ? false
      : settings.podcastProxyPlaybackEnabled,
    allowBackendMetadataLookup: !localOnlyMode,
    updateDesktopContentDownloadDir: (path) => {
      updateSetting("desktopContentDownloadDir", path);
    },
    addToast,
  });

  // Track finished episodes (for real-time UI updates without page refresh)
  const [finishedEpisodes, setFinishedEpisodes] = useState<Set<number>>(
    new Set(),
  );

  // Keep refs in sync with state
  useEffect(() => {
    currentEpisodeRef.current = currentEpisode;
  }, [currentEpisode]);

  const publishCurrentTimeImmediate = useCallback((time: number) => {
    playbackProgressStore.setCurrentTime(time);
  }, [playbackProgressStore]);

  const publishCurrentTimeFromPlayback = useCallback((time: number) => {
    const nextTime = Number.isFinite(time) ? time : 0;

    const now = getMonotonicNowMs();
    if (
      now - lastPlaybackCurrentTimeStateUpdateMsRef.current <
      CURRENT_TIME_STATE_UPDATE_INTERVAL_MS
    ) {
      return;
    }

    lastPlaybackCurrentTimeStateUpdateMsRef.current = now;
    playbackProgressStore.setCurrentTime(nextTime);
  }, [playbackProgressStore]);

  const commitActiveListeningElapsed = useCallback(() => {
    const startedAt = activeListeningSinceRef.current;
    if (startedAt === null) return;

    const now = performance.now();
    const elapsedSeconds = Math.max(0, (now - startedAt) / 1000);
    activeListeningSinceRef.current = now;

    if (elapsedSeconds <= 0) return;
    listenedSecondsRef.current += elapsedSeconds;
  }, []);

  const sendSessionUpdateBeacon = useCallback(
    (reason: "hidden" | "pagehide", isFinished = false) => {
      sessionTrackerRef.current?.sendBeacon(reason, isFinished);
    },
    [],
  );

  useEffect(() => {
    if (!isPlaying) {
      commitActiveListeningElapsed();
      activeListeningSinceRef.current = null;
      return;
    }

    activeListeningSinceRef.current = performance.now();
    const timer = window.setInterval(() => {
      commitActiveListeningElapsed();
    }, 1000);

    return () => {
      window.clearInterval(timer);
      commitActiveListeningElapsed();
      activeListeningSinceRef.current = null;
    };
  }, [isPlaying, commitActiveListeningElapsed]);

  useEffect(() => {
    playbackRateRef.current = playbackRate;
  }, [playbackRate]);

  // Audio element ref
  const audioRef = useRef<HTMLAudioElement | null>(null);

  const syncPreparedCaptionAtTime = useCallback(
    (currentTime: number, paused: boolean) => {
      const session = preparedCaptionSessionRef.current;
      if (!session || currentEpisodeRef.current?.id !== session.episodeId) {
        return;
      }

      const display = getPreparedCaptionDisplay(session.segments, currentTime);
      setLiveCaptions((state) =>
        reduceLiveCaptionState(state, {
          type: "prepared-sync",
          status: paused ? "paused" : "synced",
          partialText: display.partialText,
          recentSegments: display.recentSegments,
        }),
      );
    },
    [],
  );

  useEffect(() => {
    if (liveCaptions.source !== "prepared") return;

    const syncFromMediaClock = () => {
      const audio = audioRef.current;
      if (!audio) return;
      syncPreparedCaptionAtTime(audio.currentTime || 0, audio.paused);
    };

    // Electron desktop-file playback does not always deliver `timeupdate`
    // events consistently. Sample the authoritative media clock as a fallback
    // so prepared captions continue advancing while the local file plays.
    syncFromMediaClock();
    const intervalId = window.setInterval(
      syncFromMediaClock,
      PREPARED_CAPTION_SYNC_INTERVAL_MS,
    );
    return () => window.clearInterval(intervalId);
  }, [liveCaptions.source, syncPreparedCaptionAtTime]);

  const finalizeEpisodePlayback = useCallback(
    async (reason: "ended" | "near-end") => {
      const audio = audioRef.current;
      const episode = currentEpisodeRef.current;
      if (!audio || !episode) return false;

      // Prevent double-finalize (e.g. near-end fallback + ended event)
      if (finalizedEpisodeIdRef.current === episode.id) return false;
      finalizedEpisodeIdRef.current = episode.id;

      isFinishingRef.current = true;
      intendedPlayingRef.current = false;
      resumePendingRef.current = false;

      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      const finalPosition = dur > 0 ? dur : audio.currentTime || 0;

      // Ensure UI is consistent at finish
      publishCurrentTimeImmediate(finalPosition);
      if (dur > 0) playbackProgressStore.setDuration(dur);

      // Real-time UI update for lists
      setFinishedEpisodes((prev) => new Set([...prev, episode.id]));

      let progressEventSent = false;
      const notifyFinishedProgress = () => {
        if (progressEventSent) return;
        progressEventSent = true;
        notifyContentProgressChanged({
          sourceType: "podcast",
          contentId: String(episode.id),
          status: "finished",
          origin: "web",
        });
      };

      // Persist local completion state
      await savePositionLocal(
        episode.id,
        finalPosition,
        playbackRateRef.current,
        true,
        { desktopLocal: localOnlyMode, durationSeconds: dur || finalPosition },
      ).catch(console.error);
      if (localOnlyMode) {
        notifyFinishedProgress();
      }

      // Best-effort server updates (may fail offline)
      const tracker = sessionTrackerRef.current;
      if (tracker) {
        try {
          await tracker.end(true);
          if (sessionTrackerRef.current === tracker) {
            sessionTrackerRef.current = null;
            setSessionId(null);
          }
          tracker.dispose();
          notifyFinishedProgress();
          console.log(`[Podcast] Episode marked completed (${reason})`);
        } catch (error) {
          console.error("Failed to mark episode finished:", error);
        }
      }

      if (!localOnlyMode) {
        const localPos = await getLocalPosition(episode.id);
        if (localPos) {
          try {
            await podcastApi.syncPosition(episode.id, {
              ...localPos,
              duration: Math.round(dur || finalPosition),
            });
            notifyFinishedProgress();
          } catch (error) {
            console.warn("Failed to sync final position/duration:", error);
          }
        }
      }
      return true;
    },
    [localOnlyMode, playbackProgressStore, publishCurrentTimeImmediate],
  );

  useEffect(() => {
    finalizeEpisodePlaybackRef.current = finalizeEpisodePlayback;
  }, [finalizeEpisodePlayback]);

  // Initialize audio element
  useEffect(() => {
    if (!audioRef.current) {
      audioRef.current = new Audio();
      audioRef.current.preload = "metadata";

      audioRef.current.addEventListener("play", () => {
        const audio = audioRef.current;
        if (audio) {
          publishCurrentTimeImmediate(audio.currentTime || 0);
        }
        setIsPlaying(true);
        setIsLoading(false);
        setPlaybackErrorEpisodeId(null);
        if (preparedCaptionSessionRef.current && audio) {
          syncPreparedCaptionAtTime(audio.currentTime || 0, false);
        } else {
          realtimeCaptionControllerRef.current?.resume();
        }

        const tracker = sessionTrackerRef.current;
        if (tracker) {
          void tracker.ingest("manual").catch((error) => {
            console.warn("[Podcast] Play session update failed:", error);
          });
        }
      });

      audioRef.current.addEventListener("playing", () => {
        setIsLoading(false);
        setPlaybackErrorEpisodeId(null);
      });

      audioRef.current.addEventListener("pause", () => {
        const audio = audioRef.current;
        if (!audio) return;

        publishCurrentTimeImmediate(audio.currentTime || 0);
        setIsPlaying(false);
        if (!isFinishingRef.current) {
          if (preparedCaptionSessionRef.current) {
            syncPreparedCaptionAtTime(audio.currentTime || 0, true);
          } else {
            realtimeCaptionControllerRef.current?.pause();
          }
        }

        const userInitiatedPause = userPauseInFlightRef.current;
        userPauseInFlightRef.current = false;

        if (
          shouldMarkResumePendingOnPause({
            intendedToPlay: intendedPlayingRef.current,
            userInitiatedPause,
            audioEnded: audio.ended,
            currentTime: audio.currentTime || 0,
            duration: Number(audio.duration || 0),
          })
        ) {
          resumePendingRef.current = true;
        }
      });

      audioRef.current.addEventListener("waiting", () => {
        if (intendedPlayingRef.current) {
          setIsLoading(true);
        }
      });

      audioRef.current.addEventListener("stalled", () => {
        if (intendedPlayingRef.current) {
          setIsLoading(true);
        }
      });

      audioRef.current.addEventListener("canplay", () => {
        setIsLoading(false);
      });

      audioRef.current.addEventListener("loadedmetadata", () => {
        const audio = audioRef.current;
        if (!audio) return;
        playbackProgressStore.setDuration(audio.duration);
        publishCurrentTimeImmediate(audio.currentTime || 0);
        setIsLoading(false);
      });

      audioRef.current.addEventListener("timeupdate", () => {
        void (async () => {
          const audio = audioRef.current;
          const episode = currentEpisodeRef.current;
          if (!audio || !episode) return;

          const time = audio.currentTime;
          const dur = audio.duration;
          if (audio.paused) {
            publishCurrentTimeImmediate(time);
          } else {
            publishCurrentTimeFromPlayback(time);
          }
          if (preparedCaptionSessionRef.current) {
            syncPreparedCaptionAtTime(time, audio.paused);
          }

          // Fallback completion detection:
          // Some browsers/devices can miss 'ended' in edge cases.
          // Do NOT pause early; only finalize very close to the end.
          if (dur > 0 && time >= dur - 0.5 && !isFinishingRef.current) {
            console.log(
              "[Podcast] Near end detected (time:",
              time,
              ", duration:",
              dur,
              "), finalizing (no auto-pause)",
            );
            const didFinalize = await finalizeEpisodePlaybackRef.current?.(
              "near-end",
            );
            if (didFinalize) {
              await playNextInQueueRef.current?.();
            }
          }
        })();
      });

      audioRef.current.addEventListener("ended", () => {
        void (async () => {
          console.log("[Podcast] Ended event fired");
          intendedPlayingRef.current = false;
          resumePendingRef.current = false;
          setIsPlaying(false);

          const didFinalize = await finalizeEpisodePlaybackRef.current?.("ended");
          if (didFinalize) {
            await playNextInQueueRef.current?.();
          }
        })();
      });

      audioRef.current.addEventListener("error", (e) => {
        const audio = audioRef.current;
        if (!audio) return;
        // Ignore error when src is empty (cleanup triggers this)
        if (!audio.src || audio.src === window.location.href) return;
        console.error("Audio error:", e, audio.error);
        if (pendingLoadedMetadataHandlerRef.current) {
          audio.removeEventListener(
            "loadedmetadata",
            pendingLoadedMetadataHandlerRef.current,
          );
          pendingLoadedMetadataHandlerRef.current = null;
        }
        intendedPlayingRef.current = false;
        resumePendingRef.current = false;
        setIsLoading(false);
        setIsPlaying(false);
        setPlaybackErrorEpisodeId(currentEpisodeRef.current?.id ?? null);
        currentAudioSourceRef.current = null;
        currentAudioUrlRef.current = "";
        releaseOwnedAudioObjectUrl();
      });
    }

    return () => {
      if (audioRef.current) {
        userPauseInFlightRef.current = true;
        intendedPlayingRef.current = false;
        resumePendingRef.current = false;
        audioRef.current.pause();
        audioRef.current.src = "";
      }
    };
  }, [
    playbackProgressStore,
    publishCurrentTimeFromPlayback,
    publishCurrentTimeImmediate,
    releaseOwnedAudioObjectUrl,
    syncPreparedCaptionAtTime,
  ]);

  const tryResumeInterruptedPlayback = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio) return;

    const hidden = typeof document !== "undefined" ? document.hidden : false;
    if (
      !shouldAttemptAutoResume({
        resumePending: resumePendingRef.current,
        intendedToPlay: intendedPlayingRef.current,
        audioPaused: audio.paused,
        documentHidden: hidden,
      })
    ) {
      return;
    }

    try {
      await audio.play();
      resumePendingRef.current = false;
      setIsLoading(false);
      console.log("[Podcast] Auto-resumed after background interruption");
    } catch (error) {
      console.warn("[Podcast] Auto-resume attempt failed:", error);
    }
  }, []);

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        void tryResumeInterruptedPlayback();
      }
    };

    const handlePageShow = () => {
      void tryResumeInterruptedPlayback();
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [tryResumeInterruptedPlayback]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }

    const mediaSession = navigator.mediaSession;

    const setActionHandlerSafely = (
      action: MediaSessionAction,
      handler: MediaSessionActionHandler | null,
    ) => {
      try {
        mediaSession.setActionHandler(action, handler);
      } catch {
        // Ignore unsupported actions on older browsers.
      }
    };

    if (!currentEpisode) {
      mediaSession.metadata = null;
      mediaSession.playbackState = "none";
      setActionHandlerSafely("play", null);
      setActionHandlerSafely("pause", null);
      setActionHandlerSafely("seekbackward", null);
      setActionHandlerSafely("seekforward", null);
      return;
    }

    const artworkUrl =
      resolveListCoverImageUrl(currentEpisode) ||
      resolveListCoverImageUrl(currentFeed);

    mediaSession.metadata = new MediaMetadata({
      title: currentEpisode.title,
      artist: currentFeed?.title || "Podcast",
      album: currentFeed?.title || "LumoraLingo Podcast",
      artwork: artworkUrl
        ? [
            {
              src: artworkUrl,
              sizes: "512x512",
              type: "image/png",
            },
          ]
        : [],
    });
    mediaSession.playbackState = isPlaying ? "playing" : "paused";

    setActionHandlerSafely("play", () => {
      const audio = audioRef.current;
      if (!audio) return;
      intendedPlayingRef.current = true;
      resumePendingRef.current = false;
      void audio.play().catch((error) => {
        intendedPlayingRef.current = false;
        setIsPlaying(false);
        console.warn("[Podcast] MediaSession play failed:", error);
      });
    });

    setActionHandlerSafely("pause", () => {
      const audio = audioRef.current;
      if (!audio) return;
      userPauseInFlightRef.current = true;
      intendedPlayingRef.current = false;
      resumePendingRef.current = false;
      audio.pause();
    });

    setActionHandlerSafely("seekbackward", () => {
      const audio = audioRef.current;
      if (!audio) return;
      const next = Math.max(0, (audio.currentTime || 0) - 15);
      audio.currentTime = next;
      publishCurrentTimeImmediate(next);
    });

    setActionHandlerSafely("seekforward", () => {
      const audio = audioRef.current;
      if (!audio) return;
      const dur = Number.isFinite(audio.duration) ? audio.duration : Infinity;
      const next = Math.max(0, Math.min(dur, (audio.currentTime || 0) + 30));
      audio.currentTime = next;
      publishCurrentTimeImmediate(next);
    });

    return () => {
      setActionHandlerSafely("play", null);
      setActionHandlerSafely("pause", null);
      setActionHandlerSafely("seekbackward", null);
      setActionHandlerSafely("seekforward", null);
    };
  }, [
    currentEpisode,
    currentFeed,
    currentFeed?.title,
    isPlaying,
    currentFeed?.image_url,
    currentFeed?.artwork,
    currentEpisode?.image_url,
    currentEpisode?.artwork,
    currentEpisode?.title,
    publishCurrentTimeImmediate,
  ]);

  useEffect(() => {
    const imageUrl = resolveListCoverImageUrl(currentEpisode);
    if (!isPlaying || !imageUrl) {
      return;
    }
    return applyTemporaryPageIcons(imageUrl);
  }, [isPlaying, currentEpisode]);

  // Sync Logic (Local + Cloud)
  useEffect(() => {
    if (!currentEpisode?.id) return;

    // 1. High-frequency Local Save (1s)
    const localSaveInterval = setInterval(() => {
      if (isPlaying && audioRef.current) {
        const position = audioRef.current.currentTime;
        savePositionLocal(currentEpisode.id, position, playbackRate, false, {
          desktopLocal: localOnlyMode,
          durationSeconds: Number.isFinite(audioRef.current.duration)
            ? audioRef.current.duration
            : null,
        }).catch((e) => console.warn("[Podcast] Local save failed:", e));
      }
    }, 1000);

    // 2. Lower-frequency Cloud Sync (5s)
    const cloudSyncInterval = setInterval(async () => {
      if (localOnlyMode) {
        return;
      }
      if (isPlaying && sessionTrackerRef.current) {
        void sessionTrackerRef.current
          .ingest("heartbeat")
          .catch((e) => console.warn("[Podcast] Session update failed:", e));

        // 2. Sync Position (Resume State)
        const localPos = await getLocalPosition(currentEpisode.id);
        if (localPos) {
          podcastApi
            .syncPosition(currentEpisode.id, {
              position: localPos.position,
              timestamp: localPos.timestamp,
              deviceId: localPos.deviceId,
              deviceType: localPos.deviceType,
              playbackRate: localPos.playbackRate,
              isFinished: localPos.isFinished || false,
              duration: Math.round(audioRef.current?.duration || 0),
            })
            .catch((e) => console.warn("[Podcast] Cloud sync failed:", e));
        }
      }
    }, 5000);

    // Save on pause (Immediate Local + Sync)
    const handlePause = async () => {
      console.log("[Podcast] Paused, saving position");
      if (audioRef.current) {
        const pos = audioRef.current.currentTime;
        const isFinishing = isFinishingRef.current;
        const dur = audioRef.current.duration;

        if (sessionTrackerRef.current) {
          void sessionTrackerRef.current
            .ingest("pause", isFinishing)
            .catch((e) =>
              console.warn("[Podcast] Pause session update failed:", e),
            );
        }

        await savePositionLocal(
          currentEpisode.id,
          pos,
          playbackRate,
          isFinishing,
          {
            desktopLocal: localOnlyMode,
            durationSeconds: Number.isFinite(dur) ? dur : null,
          },
        );
        if (!localOnlyMode) {
          const localPos = await getLocalPosition(currentEpisode.id);
          if (localPos) {
            podcastApi
              .syncPosition(currentEpisode.id, {
                ...localPos,
                duration: Math.round(dur),
              })
              .catch(console.error);
          }
        }
      }
    };

    // Save on beforeunload using sendBeacon for reliability
    const handleBeforeUnload = () => {
      sendSessionUpdateBeacon("pagehide", isFinishingRef.current);
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState !== "hidden") return;
      sendSessionUpdateBeacon("hidden", false);
    };

    const handlePageHide = () => {
      sendSessionUpdateBeacon("pagehide", false);
    };

    audioRef.current?.addEventListener("pause", handlePause);
    window.addEventListener("beforeunload", handleBeforeUnload);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      clearInterval(localSaveInterval);
      clearInterval(cloudSyncInterval);
      audioRef.current?.removeEventListener("pause", handlePause);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [
    currentEpisode,
    isPlaying,
    localOnlyMode,
    sessionId,
    playbackRate,
    sendSessionUpdateBeacon,
  ]); // Removed listenedSeconds to avoid restarting interval

  // Play an episode
  // startPosition: optional position in seconds to start from (for resume)
  const playEpisode = useCallback(
    async (
      episode: PodcastEpisode,
      feed: PodcastFeed,
      startPosition: number | null = null,
      queue: PlaybackQueueItem[] | null = null,
      playbackContext?: PodcastPlaybackContext,
    ) => {
      if (!episode?.audio_url) return;
      const audioSourceRequestId = ++audioSourceRequestIdRef.current;

      const activeAudio = audioRef.current;
      if (activeAudio && !activeAudio.paused) {
        activeAudio.pause();
        setIsPlaying(false);
      }

      let effectiveQueue = queue;
      let effectivePlaybackContext: PodcastPlaybackContext = playbackContext ?? {
        mode: "single",
      };

      liveCaptionStartRequestIdRef.current += 1;
      liveCaptionStartingRef.current = false;
      preparedCaptionLoadAbortRef.current?.abort();
      preparedCaptionLoadAbortRef.current = null;
      preparedCaptionSessionRef.current = null;
      if (preparedCaptionCacheRef.current?.episodeId !== episode.id) {
        preparedCaptionCacheRef.current = null;
      }
      await realtimeCaptionControllerRef.current?.dispose();
      realtimeCaptionControllerRef.current = null;
      currentAudioSourceRef.current = null;
      currentAudioUrlRef.current = "";
      setLiveCaptions(createInitialLiveCaptionState());

      setIsLoading(true);
      setPlaybackErrorEpisodeId(null);
      intendedPlayingRef.current = true;
      resumePendingRef.current = false;
      userPauseInFlightRef.current = false;
      isFinishingRef.current = false; // Reset finishing flag
      finalizedEpisodeIdRef.current = null;

      // End previous session if exists
      if (sessionTrackerRef.current) {
        try {
          await sessionTrackerRef.current.end(false);
        } catch (e) {
          console.error("Failed to end previous session:", e);
        }
        sessionTrackerRef.current.dispose();
        sessionTrackerRef.current = null;
      }

      // Set new episode
      setCurrentEpisode(episode);
      setCurrentFeed(feed);
      lastPlaybackCurrentTimeStateUpdateMsRef.current = Number.NEGATIVE_INFINITY;
      playbackProgressStore.reset();
      listenedSecondsRef.current = 0;
      activeListeningSinceRef.current = null;
      finalizedEpisodeIdRef.current = null;

      if (effectiveQueue && effectiveQueue.length > 0) {
        const currentIndex = effectiveQueue.findIndex(
          (item) => item.episode.id === episode.id,
        );
        const nextQueue = currentIndex >= 0 ? effectiveQueue : null;
        playbackQueueRef.current = nextQueue;
        queueIndexRef.current = nextQueue ? currentIndex : -1;
        setCurrentPlaybackQueue(nextQueue);
        setCurrentPlaybackQueueIndex(nextQueue ? currentIndex : -1);
      } else {
        clearPlaybackQueue();
      }
      playbackContextRef.current = effectivePlaybackContext;
      setCurrentPlaybackContext(effectivePlaybackContext);

      // Get resume position (use provided startPosition or fetch from API)
      let resumePosition = startPosition ?? 0;
      let resumeIsFinished = Boolean(episode.is_finished);
      if (startPosition === null) {
        try {
          // Use getLatestPosition which checks local and server (with conflict resolution)
          const { position, isFinished } = await getLatestPosition(episode.id, {
            desktopLocal: localOnlyMode,
          });
          resumePosition = position || 0;
          resumeIsFinished = Boolean(isFinished || episode.is_finished);
        } catch (e) {
          console.error("Failed to get position:", e);
          resumePosition = 0;
        }
      }
      const audio = audioRef.current;
      if (!audio) {
        setIsLoading(false);
        return;
      }

      if (pendingLoadedMetadataHandlerRef.current) {
        audio.removeEventListener(
          "loadedmetadata",
          pendingLoadedMetadataHandlerRef.current,
        );
        pendingLoadedMetadataHandlerRef.current = null;
      }

      // Define handler for when audio metadata is loaded
      const handleLoaded = async () => {
        if (audioSourceRequestId !== audioSourceRequestIdRef.current) return;
        pendingLoadedMetadataHandlerRef.current = null;
        // RSS duration can be stale; use media metadata to distinguish an
        // end-position replay from a completed episode replayed mid-track.
        const loadedDuration =
          Number.isFinite(audio.duration) && audio.duration > 0
            ? audio.duration
            : Number(episode.duration_seconds || 0);
        if (
          resumeIsFinished &&
          loadedDuration > 0 &&
          resumePosition >= loadedDuration - 0.5
        ) {
          resumePosition = 0;
        }
        console.log(
          "[Podcast] loadedmetadata fired, resumePosition:",
          resumePosition,
        );

        // Seek to resume position
        if (resumePosition > 0) {
          console.log("[Podcast] Seeking to:", resumePosition);
          audio.currentTime = resumePosition;
          publishCurrentTimeImmediate(audio.currentTime || resumePosition);
          // Wait a tick for seek to complete
          await new Promise((resolve) => setTimeout(resolve, 100));
          console.log("[Podcast] After seek, currentTime:", audio.currentTime);
        } else {
          publishCurrentTimeImmediate(audio.currentTime || 0);
        }

        // Start server session only when a remote backend is the authority.
        if (!localOnlyMode) {
          try {
            const tracker = new PodcastSessionTracker({
              episodeId: episode.id,
              listeningMode: "normal",
              playbackContext: effectivePlaybackContext,
              getSnapshot: () => {
                const node = audioRef.current;
                return {
                  positionSeconds: node?.currentTime || 0,
                  playbackRate: playbackRateRef.current || 1,
                  isPlaying: Boolean(node && !node.paused),
                };
              },
            });
            sessionTrackerRef.current = tracker;

            const started = await tracker.start();
            setSessionId(started.session_id);
          } catch (e) {
            sessionTrackerRef.current = null;
            setSessionId(null);
            console.error("Failed to start session:", e);
          }
        } else {
          sessionTrackerRef.current = null;
          setSessionId(null);
        }

        // Apply playback rate
        if (playbackRate !== 1) {
          console.log("[Podcast] Applying playbackRate:", playbackRate);
          audio.playbackRate = playbackRate;
        }

        if (!intendedPlayingRef.current) {
          setIsLoading(false);
          return;
        }

        // Play
        try {
          await audio.play();
          trackEvent(buildPodcastPlayPauseEvent(episode.id, "play"));
          console.log(
            "[Podcast] Playing from:",
            audio.currentTime,
            "at rate:",
            audio.playbackRate,
          );
        } catch (e) {
          intendedPlayingRef.current = false;
          resumePendingRef.current = false;
          setIsPlaying(false);
          setPlaybackErrorEpisodeId(episode.id);
          console.error("Playback failed:", e);
        }
        setIsLoading(false);
      };

      // CRITICAL: Add listener BEFORE setting src to avoid race condition
      // The loadedmetadata event might fire immediately if audio is cached
      pendingLoadedMetadataHandlerRef.current = handleLoaded;
      audio.addEventListener("loadedmetadata", handleLoaded, { once: true });

      try {
        const resolvedSource = await resolvePodcastAudioSource(
          episode.id,
          episode.audio_url,
          {
            proxyPlaybackEnabled: localOnlyMode
              ? false
              : settings.podcastProxyPlaybackEnabled,
          },
        );
        const fallbackSrc = episode.audio_url;
        const audioSrc = resolvedSource.audioUrl || fallbackSrc;
        const ownedObjectUrl =
          resolvedSource.ownedObjectUrl ??
          ((resolvedSource.source === "cache" ||
            resolvedSource.source === "desktop-file") &&
          audioSrc.startsWith("blob:")
            ? audioSrc
            : null);
        if (audioSourceRequestId !== audioSourceRequestIdRef.current) {
          revokeOwnedAudioObjectUrl(ownedObjectUrl);
          return;
        }
        currentAudioSourceRef.current = resolvedSource.source;
        currentAudioUrlRef.current = audioSrc;
        setLiveCaptions((state) =>
          reduceLiveCaptionState(state, {
            type: "availability",
            isAvailable: canUseRealtimeCaptionsForPodcastAudio(
              resolvedSource.source,
              audioSrc,
            ),
          }),
        );

        // MediaElementAudioSourceNode silences cross-origin media unless the
        // element entered CORS mode before src was assigned. Desktop streams
        // opt into CORS so the Live CC Web Audio fallback cannot mute playback.
        audio.crossOrigin =
          resolvedSource.source === "desktop-file" &&
          !audioSrc.startsWith("blob:")
            ? "anonymous"
            : null;

        // Now set the source - this triggers loading
        replaceOwnedAudioObjectUrl(ownedObjectUrl);
        userPauseInFlightRef.current = true;
        audio.src = audioSrc;
        console.log(
          "[Podcast] Set audio src, source:",
          resolvedSource.source,
          "resumePosition:",
          resumePosition,
        );
      } catch (error) {
        if (audioSourceRequestId !== audioSourceRequestIdRef.current) return;
        if (pendingLoadedMetadataHandlerRef.current) {
          audio.removeEventListener(
            "loadedmetadata",
            pendingLoadedMetadataHandlerRef.current,
          );
          pendingLoadedMetadataHandlerRef.current = null;
        }
        intendedPlayingRef.current = false;
        resumePendingRef.current = false;
        setIsPlaying(false);
        setIsLoading(false);
        setPlaybackErrorEpisodeId(episode.id);
        currentAudioSourceRef.current = null;
        currentAudioUrlRef.current = "";
        audio.src = "";
        releaseOwnedAudioObjectUrl();
        setLiveCaptions((state) =>
          reduceLiveCaptionState(state, {
            type: "availability",
            isAvailable: false,
          }),
        );
        console.error("Failed to resolve podcast audio source:", error);
      }
    },
    [
      clearPlaybackQueue,
      localOnlyMode,
      playbackProgressStore,
      playbackRate,
      publishCurrentTimeImmediate,
      releaseOwnedAudioObjectUrl,
      replaceOwnedAudioObjectUrl,
      revokeOwnedAudioObjectUrl,
      settings.podcastProxyPlaybackEnabled,
    ],
  );

  const playNextInQueue = useCallback(async () => {
    const queue = playbackQueueRef.current;
    const currentIndex = queueIndexRef.current;
    const context = playbackContextRef.current;

    if (!queue || currentIndex < 0) {
      if (context.mode !== "playlist" && context.mode !== "channel") return;
      if (localOnlyMode) return;
      try {
        const nextItem = await podcastApi.getCurrentPodcastListNext(
          currentEpisodeRef.current?.id,
        );
        if (nextItem?.episode && nextItem.feed) {
          await playEpisode(nextItem.episode, nextItem.feed, null, null, context);
        }
      } catch (error) {
        console.warn("Failed to resolve next podcast source item:", error);
      }
      return;
    }

    const nextIndex = currentIndex + 1;
    if (nextIndex < queue.length) {
      const nextItem = queue[nextIndex];
      await playEpisode(
        nextItem.episode,
        nextItem.feed,
        null,
        queue,
        playbackContextRef.current,
      );
      return;
    }

    if (context.mode !== "playlist" && context.mode !== "channel") {
      clearPlaybackQueue();
      return;
    }
    if (localOnlyMode) {
      clearPlaybackQueue();
      return;
    }

    try {
      const nextItem = await podcastApi.getCurrentPodcastListNext(
        currentEpisodeRef.current?.id,
      );
      if (!nextItem?.episode || !nextItem.feed) {
        clearPlaybackQueue();
        return;
      }
      await playEpisode(nextItem.episode, nextItem.feed, null, null, context);
    } catch (error) {
      console.warn("Failed to resolve next podcast source item:", error);
      clearPlaybackQueue();
    }
  }, [clearPlaybackQueue, localOnlyMode, playEpisode]);

  useEffect(() => {
    playNextInQueueRef.current = playNextInQueue;
  }, [playNextInQueue]);

  const pause = useCallback(() => {
    const audio = audioRef.current;
    const wasActive = Boolean(
      audio && (!audio.paused || intendedPlayingRef.current),
    );

    intendedPlayingRef.current = false;
    resumePendingRef.current = false;
    setIsPlaying(false);
    setIsLoading(false);

    if (audio && !audio.paused) {
      userPauseInFlightRef.current = true;
      audio.pause();
    }

    if (wasActive) {
      trackEvent(
        buildPodcastPlayPauseEvent(
          currentEpisodeRef.current?.id,
          "pause",
        ),
      );
    }
  }, []);

  // Toggle play/pause
  const togglePlayPause = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;

    if (!audio.paused || isLoading) {
      pause();
    } else {
      intendedPlayingRef.current = true;
      resumePendingRef.current = false;
      setIsLoading(true);
      audio
        .play()
        .then(() => {
          trackEvent(buildPodcastPlayPauseEvent(currentEpisode?.id, "play"));
        })
        .catch((error) => {
          intendedPlayingRef.current = false;
          setIsPlaying(false);
          setIsLoading(false);
          setPlaybackErrorEpisodeId(currentEpisode?.id ?? null);
          console.error(error);
        });
    }
  }, [currentEpisode?.id, isLoading, pause]);

  // Seek to position
  const seek = useCallback(
    (seconds: number) => {
      if (audioRef.current) {
        audioRef.current.currentTime = seconds;
        publishCurrentTimeImmediate(seconds);
        if (preparedCaptionSessionRef.current) {
          syncPreparedCaptionAtTime(seconds, audioRef.current.paused);
        } else {
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "clear-partial" }),
          );
        }
        trackEvent({
          event_name: "podcast_seek",
          module: "podcast",
          action: "seek",
          source_type: "podcast",
          content_id: currentEpisode ? String(currentEpisode.id) : undefined,
          position_seconds: seconds,
        });
      }
    },
    [currentEpisode, publishCurrentTimeImmediate, syncPreparedCaptionAtTime],
  );

  // Skip forward/backward
  const skip = useCallback(
    (seconds: number) => {
      if (audioRef.current) {
        const nextTime = Math.max(
          0,
          Math.min(
            audioRef.current.duration,
            audioRef.current.currentTime + seconds,
          ),
        );
        audioRef.current.currentTime = nextTime;
        publishCurrentTimeImmediate(nextTime);
        if (preparedCaptionSessionRef.current) {
          syncPreparedCaptionAtTime(nextTime, audioRef.current.paused);
        } else {
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "clear-partial" }),
          );
        }
      }
    },
    [publishCurrentTimeImmediate, syncPreparedCaptionAtTime],
  );

  // Set playback rate
  const setPlaybackRate = useCallback(
    (rate: number) => {
      if (audioRef.current) {
        audioRef.current.playbackRate = rate;
      }
      setPlaybackRateState(rate);
      updateSetting("podcastSpeed", rate);
      trackEvent({
        event_name: "podcast_speed_change",
        module: "podcast",
        action: "rate_change",
        source_type: "podcast",
        content_id: currentEpisode ? String(currentEpisode.id) : undefined,
        attributes: { rate },
      });
    },
    [currentEpisode, updateSetting],
  );

  // Stop and cleanup
  const stop = useCallback(async () => {
    audioSourceRequestIdRef.current += 1;
    liveCaptionStartRequestIdRef.current += 1;
    liveCaptionStartingRef.current = false;
    preparedCaptionLoadAbortRef.current?.abort();
    preparedCaptionLoadAbortRef.current = null;
    preparedCaptionSessionRef.current = null;
    preparedCaptionCacheRef.current = null;
    await realtimeCaptionControllerRef.current?.dispose();
    realtimeCaptionControllerRef.current = null;
    currentAudioSourceRef.current = null;
    currentAudioUrlRef.current = "";
    setLiveCaptions(createInitialLiveCaptionState());

    if (sessionTrackerRef.current) {
      try {
        await sessionTrackerRef.current.end(false);
      } catch (e) {
        console.error("Failed to end session:", e);
      }
      sessionTrackerRef.current.dispose();
      sessionTrackerRef.current = null;
    }

    if (audioRef.current) {
      if (pendingLoadedMetadataHandlerRef.current) {
        audioRef.current.removeEventListener(
          "loadedmetadata",
          pendingLoadedMetadataHandlerRef.current,
        );
        pendingLoadedMetadataHandlerRef.current = null;
      }
      userPauseInFlightRef.current = true;
      intendedPlayingRef.current = false;
      resumePendingRef.current = false;
      audioRef.current.pause();
      audioRef.current.src = "";
    }
    releaseOwnedAudioObjectUrl();

    setCurrentEpisode(null);
    setCurrentFeed(null);
    setIsPlaying(false);
    setSessionId(null);
    playbackProgressStore.reset();
    setPlaybackErrorEpisodeId(null);
    listenedSecondsRef.current = 0;
    activeListeningSinceRef.current = null;
    clearPlaybackQueue();
    playbackContextRef.current = { mode: "single" };
    setCurrentPlaybackContext({ mode: "single" });
  }, [clearPlaybackQueue, playbackProgressStore, releaseOwnedAudioObjectUrl]);

  const clearLiveCaptions = useCallback(() => {
    setLiveCaptions((state) => reduceLiveCaptionState(state, { type: "clear" }));
  }, []);

  const stopLiveCaptions = useCallback(async () => {
    liveCaptionStartRequestIdRef.current += 1;
    liveCaptionStartingRef.current = false;
    preparedCaptionLoadAbortRef.current?.abort();
    preparedCaptionLoadAbortRef.current = null;
    preparedCaptionSessionRef.current = null;

    const controller = realtimeCaptionControllerRef.current;
    realtimeCaptionControllerRef.current = null;
    if (controller) {
      await controller.stop();
    }
    setLiveCaptions((state) => {
      const cleared = reduceLiveCaptionState(state, { type: "clear" });
      const withoutSource = reduceLiveCaptionState(cleared, {
        type: "source",
        source: null,
      });
      return reduceLiveCaptionState(withoutSource, {
        type: "status",
        status: "idle",
      });
    });
  }, []);

  const startLiveCaptions = useCallback(async () => {
    const audio = audioRef.current;
    const episode = currentEpisodeRef.current;
    if (!audio || !episode) return;

    const isAvailable = canUseRealtimeCaptionsForPodcastAudio(
      currentAudioSourceRef.current,
      currentAudioUrlRef.current,
    );
    if (!isAvailable) {
      addToast("Download episode first to use live captions.", "info");
      setLiveCaptions((state) =>
        reduceLiveCaptionState(state, {
          type: "availability",
          isAvailable: false,
        }),
      );
      return;
    }

    if (
      realtimeCaptionControllerRef.current ||
      preparedCaptionSessionRef.current ||
      liveCaptionStartingRef.current
    ) {
      return;
    }

    const requestId = ++liveCaptionStartRequestIdRef.current;
    liveCaptionStartingRef.current = true;
    const isCurrentRequest = () =>
      liveCaptionStartRequestIdRef.current === requestId &&
      currentEpisodeRef.current?.id === episode.id;

    setLiveCaptions((state) => {
      const cleared = reduceLiveCaptionState(state, { type: "clear" });
      const withoutSource = reduceLiveCaptionState(cleared, {
        type: "source",
        source: null,
      });
      return reduceLiveCaptionState(withoutSource, {
        type: "status",
        status: "connecting",
      });
    });

    try {
      // Download metadata and the current player episode can predate a newly
      // completed retranscription. Probe the authoritative bundle instead of
      // using transcript_status as a freshness gate.
      const shouldLoadPreparedTranscript =
        currentAudioSourceRef.current === "desktop-file";

      if (shouldLoadPreparedTranscript) {
        let preparedSession =
          preparedCaptionCacheRef.current?.episodeId === episode.id
            ? preparedCaptionCacheRef.current
            : null;

        if (!preparedSession) {
          const abortController = new AbortController();
          preparedCaptionLoadAbortRef.current = abortController;
          try {
            const bundle = await getContentPlayerBundle(
              "podcast",
              String(episode.id),
              undefined,
              { signal: abortController.signal },
            );
            const segments = extractPreparedCaptionSegments(bundle);
            if (segments.length > 0) {
              preparedSession = { episodeId: episode.id, segments };
              preparedCaptionCacheRef.current = preparedSession;
            }
          } catch (error) {
            if (abortController.signal.aborted || !isCurrentRequest()) {
              return;
            }
            const reason =
              error instanceof Error && error.message
                ? ` (${error.message})`
                : "";
            console.info(
              `[Podcast] Prepared captions unavailable${reason}; using realtime captions.`,
            );
          } finally {
            if (preparedCaptionLoadAbortRef.current === abortController) {
              preparedCaptionLoadAbortRef.current = null;
            }
          }
        }

        if (!isCurrentRequest()) return;
        if (
          preparedSession &&
          hasPreparedCaptionCoverageAtTime(
            preparedSession.segments,
            audio.currentTime || 0,
          )
        ) {
          preparedCaptionSessionRef.current = preparedSession;
          syncPreparedCaptionAtTime(audio.currentTime || 0, audio.paused);
          return;
        }
        if (preparedSession) {
          console.info(
            "[Podcast] Prepared captions end before the current playhead; using realtime captions.",
          );
        }
      }

      if (!isCurrentRequest()) return;
      setLiveCaptions((state) =>
        reduceLiveCaptionState(state, {
          type: "source",
          source: "realtime",
        }),
      );

      const controller = new PodcastRealtimeCaptionController({
        audio,
        wsUrl: appendRealtimeCaptionProxyUpstreamUrl(
          appendRealtimeCaptionProvider(
            resolveWsUrl(REALTIME_CAPTION_PROXY_WS_PATH),
            settings.realtimeCaptionProvider,
          ),
          settings.realtimeCaptionWsUrl,
        ),
        onStatus: (status) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "status", status }),
          );
        },
        onDelta: (delta) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "delta", delta }),
          );
        },
        onDone: (text) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "done", text }),
          );
          realtimeCaptionControllerRef.current = null;
        },
        onError: (message) => {
          if (realtimeCaptionControllerRef.current !== controller) return;
          setLiveCaptions((state) =>
            reduceLiveCaptionState(state, { type: "error", message }),
          );
          void controller.dispose();
          realtimeCaptionControllerRef.current = null;
        },
      });

      realtimeCaptionControllerRef.current = controller;
      try {
        await controller.start();
      } catch (error) {
        if (!isCurrentRequest()) return;
        realtimeCaptionControllerRef.current = null;
        const message =
          error instanceof Error &&
          error.message === "Realtime caption server unavailable."
            ? error.message
            : "Couldn't capture local playback audio.";
        setLiveCaptions((state) =>
          reduceLiveCaptionState(state, {
            type: "error",
            message,
          }),
        );
      }
    } finally {
      if (liveCaptionStartRequestIdRef.current === requestId) {
        liveCaptionStartingRef.current = false;
      }
    }
  }, [
    addToast,
    settings.realtimeCaptionProvider,
    settings.realtimeCaptionWsUrl,
    syncPreparedCaptionAtTime,
  ]);

  const value = useMemo<PodcastContextValue>(
    () => ({
      // Playback State
      currentEpisode,
      currentFeed,
      currentPlaybackQueue,
      currentPlaybackQueueIndex,
      currentPlaybackContext,
      playbackErrorEpisodeId,
      isPlaying,
      isLoading,
      playbackRate,

      // Download State
      downloadState,
      offlineEpisodes,
      storageInfo,
      finishedEpisodes,
      liveCaptions,

      // Playback Actions
      playEpisode,
      pause,
      togglePlayPause,
      seek,
      skip,
      stop,
      setPlaybackRate,

      // Download Actions
      startDownload,
      cancelDownload,
      removeDownload,
      clearAllDownloads,
      startLiveCaptions,
      stopLiveCaptions,
      clearLiveCaptions,
    }),
    [
      cancelDownload,
      clearAllDownloads,
      clearLiveCaptions,
      currentEpisode,
      currentFeed,
      currentPlaybackContext,
      currentPlaybackQueue,
      currentPlaybackQueueIndex,
      downloadState,
      finishedEpisodes,
      isLoading,
      isPlaying,
      liveCaptions,
      offlineEpisodes,
      pause,
      playEpisode,
      playbackErrorEpisodeId,
      playbackRate,
      removeDownload,
      seek,
      setPlaybackRate,
      skip,
      startDownload,
      startLiveCaptions,
      stop,
      stopLiveCaptions,
      storageInfo,
      togglePlayPause,
    ],
  );

  return (
    <PodcastContext.Provider value={value}>
      <PodcastPlaybackProgressContext.Provider value={playbackProgressStore}>
        <PodcastPlaybackSideEffects
          currentEpisode={currentEpisode}
          currentFeed={currentFeed}
          isPlaying={isPlaying}
          playbackRate={playbackRate}
          liveCaptions={liveCaptions}
        />
        {children}
      </PodcastPlaybackProgressContext.Provider>
    </PodcastContext.Provider>
  );
}

export function usePodcast() {
  const context = useContext(PodcastContext);
  if (!context) {
    throw new Error("usePodcast must be used within PodcastProvider");
  }
  return context;
}

export default PodcastContext;

export type {
  PodcastEpisode,
  PodcastFeed,
  PlaybackQueueItem,
  DownloadItemState,
  StorageInfo,
  PodcastContextValue,
  PodcastPlaybackProgress,
};
