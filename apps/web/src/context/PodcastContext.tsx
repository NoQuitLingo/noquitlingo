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
import { useI18n } from "@lumoralingo/i18n/react";
import { useAssistantPlayback } from "@lumoralingo/shared/assistant";
import {
  INSECURE_PODCAST_AUDIO,
  isInsecurePodcastAudioError,
} from "@lumoralingo/shared/podcast-media";
import { authService, type PodcastSessionIdentity } from "@lumoralingo/api";
import { useGlobalState } from "./GlobalContext";
import { useOptionalDesktopRuntime } from "./DesktopRuntimeContext";
import * as podcastApi from "../api/podcast";
import { useToast } from "../components/ui";
import {
  savePositionLocal,
  getLocalPosition,
  getLatestPosition,
} from "../utils/localProgress";
import {
  isDesktopRuntime,
  onDesktopPodcastMediaFailure,
} from "../utils/desktopBridge";
import { resolvePodcastAudioSource } from "../views/player/podcastAudioSource";
import {
  usePodcastDownloadManager,
  type DownloadItemState,
  type StorageInfo,
} from "./podcast/usePodcastDownloadManager";
import { trackEvent } from "../utils/analyticsTracker";
import { buildPodcastPlayPauseEvent } from "../utils/podcastAnalytics";
import {
  isPodcastPlaybackNearCompletion,
  notifyContentProgressChanged,
  PODCAST_SESSION_HEARTBEAT_MS,
  usePodcastRecentTranscription,
  type PodcastRecentTranscription,
  type RecentPodcastAudioWindow,
} from "@lumoralingo/shared";
import {
  createPodcastTasksActivityContribution,
  mediaActivity,
  podcastActivity,
  usePodcastBackgroundTasks,
  type ActivityResourceRef,
} from "@lumoralingo/shared/current-activity";
import {
  createPodcastPlaybackRecoveryController,
  shouldAttemptAutoResume,
  shouldMarkResumePendingOnPause,
  type PodcastPlaybackRecoveryController,
  type PodcastPlaybackRecoveryEvent,
  type PodcastPlaybackRecoveryPhase,
  type PodcastPlaybackRecoveryRequest,
  type PodcastPlaybackRecoverySnapshot,
} from "./podcast/playbackRecovery";
import { PodcastSessionTracker } from "./podcast/PodcastSessionTracker";
import type { LiveCaptionState } from "./podcast/realtimeCaptionState";
import { usePodcastLiveCaptions } from "./podcast/usePodcastLiveCaptions";
import { useAiFeaturePermission } from "../hooks/useAiPermissions";
import { RecentPodcastAudio } from "../views/player/recentPodcastAudio";
import {
  disposePodcastPlaybackAudioGraph,
  hasPodcastPlaybackAudioGraph,
} from "./podcast/podcastPlaybackAudioGraph";
import { applyTemporaryPageIcons } from "../utils/pageIcon";
import { useAuth } from "./AuthContext";
import { resolveListCoverImageUrl } from "../utils/coverResource";
import { buildPodcastPlaybackActivityContribution } from "../currentActivity/buildPodcastPlaybackActivityContribution";
import { getActivityPlatform } from "../currentActivity/platform";
import { useActivitySource } from "../utils/currentActivity";
import { reportWebActionFailure } from "../utils/actionFailureReporting";
import {
  webAudioOwnership,
  type WebAudioOwnershipLease,
} from "../services/WebAudioOwnership";
import { claimAudioWithActivity } from "../telemetry/claimAudioWithActivity";
import { webUsageActivity } from "../telemetry/invitationActivity";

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

function podcastActivityResource(
  episode: PodcastEpisode,
  feed?: PodcastFeed | null,
): ActivityResourceRef {
  return {
    type: "podcast_episode",
    id: String(episode.id),
    title: episode.title,
    sourceId: feed ? String(feed.id) : undefined,
    sourceTitle: feed?.title,
  };
}

function isRecoverablePodcastMediaError(code: number | null): boolean {
  // Chromium reports transport failures such as ERR_CONNECTION_CLOSED as
  // MEDIA_ERR_NETWORK (2). Some failures arrive before MediaError is filled,
  // so an unknown code gets the same single bounded recovery attempt.
  return code === null || code === 2;
}

type PodcastPlaybackContext = podcastApi.PodcastPlaybackContext;

interface PodcastContextValue {
  currentEpisode: PodcastEpisode | null;
  currentFeed: PodcastFeed | null;
  currentPlaybackQueue: PlaybackQueueItem[] | null;
  currentPlaybackQueueIndex: number;
  currentPlaybackContext: PodcastPlaybackContext;
  playbackErrorEpisodeId: number | null;
  playbackPhase: PodcastPlaybackRecoveryPhase;
  playbackFailureCode?: string | null;
  isPlaying: boolean;
  isLoading: boolean;
  playbackRate: number;
  downloadState: Record<number, DownloadItemState>;
  offlineEpisodes: Set<number>;
  offlineEpisodesLoading: boolean;
  offlineEpisodesError: boolean;
  reloadOfflineEpisodes: () => void;
  storageInfo: StorageInfo | null;
  finishedEpisodes: Set<number>;
  liveCaptions: LiveCaptionState & { requiresDownload: boolean };
  recentTranscription: PodcastRecentTranscription & { close?: () => void };
  playEpisode: (
    episode: PodcastEpisode,
    feed: PodcastFeed | null,
    startPosition?: number | null,
    queue?: PlaybackQueueItem[] | null,
    playbackContext?: PodcastPlaybackContext,
  ) => Promise<void>;
  resumeLoadedEpisode: (episodeId: number) => boolean;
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

interface PlayEpisodeOptions {
  preserveRecoveryAttempt?: boolean;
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

const INITIAL_PODCAST_PLAYBACK_PROGRESS: PodcastPlaybackProgress =
  Object.freeze({
    currentTime: 0,
    duration: 0,
  });

const INACTIVE_PODCAST_PLAYBACK_RECOVERY_SNAPSHOT = Object.freeze({
  phase: "idle",
  automaticAttemptsUsed: 0,
  failureReason: null,
}) satisfies PodcastPlaybackRecoverySnapshot;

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
      const nextTime = Number.isFinite(currentTime)
        ? Math.max(0, currentTime)
        : 0;
      publish({ ...snapshot, currentTime: nextTime });
    },
    setDuration: (duration) => {
      const nextDuration = Number.isFinite(duration)
        ? Math.max(0, duration)
        : 0;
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
  currentPlaybackQueue: PlaybackQueueItem[] | null;
  currentPlaybackQueueIndex: number;
  currentPlaybackContext: PodcastPlaybackContext;
  isPlaying: boolean;
  playbackRate: number;
  liveCaptions: LiveCaptionState;
}

function PodcastPlaybackSideEffects({
  currentEpisode,
  currentFeed,
  currentPlaybackQueue,
  currentPlaybackQueueIndex,
  currentPlaybackContext,
  isPlaying,
  playbackRate,
  liveCaptions,
}: PodcastPlaybackSideEffectsProps) {
  const { currentTime, duration } = usePodcastPlaybackProgress();
  const roundedActivityPositionSec = Math.floor(
    Math.max(0, Number(currentTime || 0)),
  );
  const podcastPlaybackActivityContribution = useMemo(
    () =>
      buildPodcastPlaybackActivityContribution({
        currentEpisode,
        currentFeed,
        playback: {
          isPlaying,
          positionSec: roundedActivityPositionSec,
          durationSec: Math.max(0, Number(duration || 0)),
          playbackRate,
        },
        playbackSource: currentPlaybackContext,
        queue: currentPlaybackQueue,
        queueIndex: currentPlaybackQueueIndex,
        liveCaptions: {
          enabled:
            liveCaptions.source !== null &&
            liveCaptions.status !== "idle" &&
            liveCaptions.status !== "error" &&
            liveCaptions.status !== "stopping",
          status: liveCaptions.status,
          source: liveCaptions.source || undefined,
          partialText: liveCaptions.partialText,
          recentSegments: liveCaptions.recentSegments,
        },
      }),
    [
      currentEpisode,
      currentFeed,
      currentPlaybackContext,
      currentPlaybackQueue,
      currentPlaybackQueueIndex,
      duration,
      isPlaying,
      liveCaptions,
      playbackRate,
      roundedActivityPositionSec,
    ],
  );
  const podcastPlaybackActivitySignature = useMemo(
    () => JSON.stringify(podcastPlaybackActivityContribution?.state ?? null),
    [podcastPlaybackActivityContribution?.state],
  );

  useActivitySource(
    "web:podcast-provider",
    podcastPlaybackActivityContribution
      ? {
          contribution: podcastPlaybackActivityContribution,
          role: "companion",
          attention: "background",
          signature: podcastPlaybackActivitySignature,
        }
      : null,
  );

  const previousCaptionStateRef = useRef<{
    episodeId: string;
    status: LiveCaptionState["status"];
    source: LiveCaptionState["source"];
    activated: boolean;
  } | null>(null);
  useEffect(() => {
    if (!currentEpisode) {
      previousCaptionStateRef.current = null;
      return;
    }
    const episodeId = String(currentEpisode.id);
    const previous = previousCaptionStateRef.current;
    const sameEpisode = previous?.episodeId === episodeId;
    const resource = podcastActivityResource(currentEpisode, currentFeed);
    let activated = Boolean(sameEpisode && previous?.activated);
    if (
      (liveCaptions.status === "listening" ||
        liveCaptions.status === "synced") &&
      liveCaptions.source &&
      !activated
    ) {
      podcastActivity.liveCaptionsActivated({
        sourceId: "web:podcast-provider",
        resource,
        status: liveCaptions.status,
        source: liveCaptions.source,
      });
      activated = true;
    } else if (
      sameEpisode &&
      activated &&
      liveCaptions.status === "paused" &&
      previous?.status !== "paused"
    ) {
      podcastActivity.liveCaptionsPaused({
        sourceId: "web:podcast-provider",
        resource,
        source: liveCaptions.source || undefined,
      });
    } else if (
      sameEpisode &&
      liveCaptions.status === "error" &&
      previous?.status !== "error"
    ) {
      podcastActivity.liveCaptionsFailed({
        sourceId: "web:podcast-provider",
        resource,
        status: "error",
      });
      activated = false;
    } else if (
      sameEpisode &&
      liveCaptions.status === "idle" &&
      liveCaptions.source === null &&
      previous?.source !== null
    ) {
      podcastActivity.liveCaptionsDeactivated({
        sourceId: "web:podcast-provider",
        resource,
      });
      activated = false;
    }
    previousCaptionStateRef.current = {
      episodeId,
      status: liveCaptions.status,
      source: liveCaptions.source,
      activated,
    };
  }, [currentEpisode, currentFeed, liveCaptions.source, liveCaptions.status]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }
    const mediaSession = navigator.mediaSession;
    if (webAudioOwnership.getSnapshot().kind !== "podcast-normal") return;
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

function PodcastBackgroundTaskSideEffects() {
  const tasks = usePodcastBackgroundTasks();
  const platform = getActivityPlatform();
  const contribution = useMemo(
    () =>
      createPodcastTasksActivityContribution({
        id: "web:podcast-background-tasks",
        platform,
        tasks,
      }),
    [platform, tasks],
  );
  const signature = useMemo(
    () => JSON.stringify(contribution?.state ?? null),
    [contribution?.state],
  );

  useActivitySource(
    "web:podcast-background-tasks",
    contribution
      ? {
          contribution,
          role: "companion",
          attention: "background",
          signature,
        }
      : null,
  );
  return null;
}

const CURRENT_TIME_STATE_UPDATE_INTERVAL_MS = 250;

function getMonotonicNowMs() {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

export function PodcastProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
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
  const [playbackProgressStore] = useState(createPodcastPlaybackProgressStore);
  const lastPlaybackCurrentTimeStateUpdateMsRef = useRef(
    Number.NEGATIVE_INFINITY,
  );
  const [isLoading, setIsLoading] = useState(false);
  const [playbackRate, setPlaybackRateState] = useState(
    settings.podcastSpeed || 1,
  );
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const audioListenersRef = useRef<AbortController | null>(null);
  const audioOwnershipRef = useRef<WebAudioOwnershipLease | null>(null);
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
  const retryCurrentPlaybackRef = useRef<
    ((request?: PodcastPlaybackRecoveryRequest) => void) | null
  >(null);
  const playbackRecoveryFailureRef = useRef<
    ((failureReason: string | null) => void) | null
  >(null);
  const automaticRecoveryInFlightRef = useRef(false);
  const [playbackFailureCode, setPlaybackFailureCode] = useState<string | null>(
    null,
  );
  const [playbackPhase, setPlaybackPhase] =
    useState<PodcastPlaybackRecoveryPhase>("idle");
  const playbackRecoveryControllerRef =
    useRef<PodcastPlaybackRecoveryController | null>(null);
  const dispatchPlaybackRecovery = useCallback(
    (event: PodcastPlaybackRecoveryEvent) =>
      playbackRecoveryControllerRef.current?.dispatch(event) ??
      INACTIVE_PODCAST_PLAYBACK_RECOVERY_SNAPSHOT,
    [],
  );
  const getPlaybackRecoverySnapshot = useCallback(
    () =>
      playbackRecoveryControllerRef.current?.getSnapshot() ??
      INACTIVE_PODCAST_PLAYBACK_RECOVERY_SNAPSHOT,
    [],
  );

  useEffect(() => {
    const controller = createPodcastPlaybackRecoveryController({
      onRecoveryRequested: (request) => {
        const requestId = audioSourceRequestIdRef.current;
        void Promise.resolve().then(() => {
          if (
            audioSourceRequestIdRef.current === requestId &&
            playbackRecoveryControllerRef.current?.getSnapshot().phase ===
              "recovering"
          ) {
            retryCurrentPlaybackRef.current?.(request);
          }
        });
      },
      onSnapshotChanged: (snapshot) => {
        const visiblePhase =
          automaticRecoveryInFlightRef.current &&
          (snapshot.phase === "loading" || snapshot.phase === "buffering")
            ? "recovering"
            : snapshot.phase;
        setPlaybackPhase(visiblePhase);
        setPlaybackFailureCode(snapshot.failureReason);
      },
      onRecoveryFailed: (snapshot) => {
        reportWebActionFailure(
          { code: snapshot.failureReason ?? "recovery_exhausted" },
          { operation: "podcast.playback.recovery" },
        );
        void Promise.resolve().then(() => {
          playbackRecoveryFailureRef.current?.(snapshot.failureReason);
        });
      },
    });
    playbackRecoveryControllerRef.current = controller;
    return () => {
      if (playbackRecoveryControllerRef.current === controller) {
        playbackRecoveryControllerRef.current = null;
      }
      controller.dispose();
    };
  }, []);
  const {
    data: { liveCaptions },
    actions: {
      clear: clearLiveCaptions,
      clearAudioSource: clearLiveCaptionAudioSource,
      handlePlaybackPaused: handleLiveCaptionPlaybackPaused,
      handlePlaybackStarted: handleLiveCaptionPlaybackStarted,
      handleSeek: handleLiveCaptionSeek,
      handleTimeUpdate: handleLiveCaptionTimeUpdate,
      markAudioSourceUnavailable: markLiveCaptionAudioSourceUnavailable,
      prepareForEpisode: prepareLiveCaptionsForEpisode,
      reset: resetLiveCaptions,
      setAudioSource: setLiveCaptionAudioSource,
      start: startLiveCaptions,
      stop: stopLiveCaptions,
    },
  } = usePodcastLiveCaptions({
    audioRef,
    addToast,
  });
  const ownedAudioObjectUrlRef = useRef<string | null>(null);
  const releaseAudioTransportRef = useRef<(() => void) | undefined>(undefined);
  const audioSourceRequestIdRef = useRef(0);
  const recentAudioRef = useRef<RecentPodcastAudio | null>(null);
  const clipPausedPlayback = useRef<{
    episodeId: number;
    isCurrent: () => boolean;
  } | null>(null);
  const [recentAudioIdentity, setRecentAudioIdentity] = useState<string | null>(
    null,
  );
  const { canUse: canUploadClip, confirm: confirmClip } =
    useAiFeaturePermission("clip", Boolean(currentEpisode));
  const notifyClipPermission = useCallback(
    () => addToast(t("settings:aiConsent.permissionRequired"), "info"),
    [addToast, t],
  );
  const confirmClipUpload = useCallback(async () => {
    const current = authService.captureRuntimeGuard();
    const capture = recentAudioRef.current;
    const permitted = await confirmClip();
    if (!current() || capture !== recentAudioRef.current) return false;
    if (!permitted) notifyClipPermission();
    return permitted;
  }, [confirmClip, notifyClipPermission]);
  const snapshotRecentAudio = useCallback(
    async (seconds: 15 | 30): Promise<RecentPodcastAudioWindow | null> => {
      const capture = recentAudioRef.current;
      if (!capture) throw new Error("capture_unavailable");
      const window = await capture.snapshot(seconds, true);
      if (!window) return null;
      return {
        ...window,
        isCurrent: () =>
          recentAudioRef.current === capture && capture.isCurrent(window),
        isSameSource: () =>
          recentAudioRef.current === capture && capture.isSameSource(window),
      };
    },
    [],
  );
  const clip = usePodcastRecentTranscription({
    episodeId: recentAudioIdentity ? (currentEpisode?.id ?? null) : null,
    identity: recentAudioIdentity,
    snapshot: snapshotRecentAudio,
    canUpload: canUploadClip,
    confirmUpload: confirmClipUpload,
    prepareAudio: true,
    waitForCapture: true,
    pause: () => {
      const episodeId = currentEpisodeRef.current?.id;
      const audio = audioRef.current;
      const owner = audioOwnershipRef.current;
      const capture = recentAudioRef.current;
      const current = authService.captureRuntimeGuard();
      const wasPlaying = audio && !audio.paused;
      pause();
      if (
        !audio ||
        !episodeId ||
        !wasPlaying ||
        !owner?.isCurrent() ||
        !capture
      )
        return;
      const position = audio.currentTime;
      const rate = audio.playbackRate;
      clipPausedPlayback.current = {
        episodeId,
        isCurrent: () =>
          current() &&
          owner.isCurrent() &&
          recentAudioRef.current === capture &&
          audioRef.current === audio &&
          audio.paused &&
          !audio.error &&
          audio.currentTime === position &&
          audio.playbackRate === rate,
      };
    },
  });
  const requestClip = clip.transcribe;
  const transcribeRecentClip = useCallback<
    PodcastRecentTranscription["transcribe"]
  >(
    async (trigger) => {
      if (!canUploadClip()) {
        notifyClipPermission();
        return;
      }
      await requestClip({
        ...trigger,
        onNotReady:
          trigger?.onNotReady ??
          (() =>
            addToast(t("player:recentTranscription.notReadyNotice"), "info")),
      });
    },
    [addToast, canUploadClip, notifyClipPermission, requestClip, t],
  );
  const clearClip = clip.clear;
  const clearRecentClip = useCallback(() => {
    clipPausedPlayback.current = null;
    clearClip();
  }, [clearClip]);

  const revokeOwnedAudioObjectUrl = useCallback((objectUrl: string | null) => {
    if (!objectUrl) return;
    try {
      URL.revokeObjectURL(objectUrl);
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "podcast.audio_object_url.revoke",
        severity: "warning",
      });
    }
  }, []);

  const replaceOwnedAudioObjectUrl = useCallback(
    (nextObjectUrl: string | null, releaseTransport?: () => void) => {
      releaseAudioTransportRef.current?.();
      releaseAudioTransportRef.current = releaseTransport;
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
  const [sessionId, setSessionId] = useState<PodcastSessionIdentity | null>(
    null,
  );
  const activeListeningSinceRef = useRef<number | null>(null);
  const sessionTrackerRef = useRef<PodcastSessionTracker | null>(null);

  useEffect(() => {
    return () => {
      audioSourceRequestIdRef.current += 1;
      retryCurrentPlaybackRef.current = null;
      playbackRecoveryFailureRef.current = null;
      releaseOwnedAudioObjectUrl();
      audioOwnershipRef.current?.release();
      audioOwnershipRef.current = null;
      sessionTrackerRef.current?.dispose();
      sessionTrackerRef.current = null;
    };
  }, [releaseOwnedAudioObjectUrl]);

  // Refs for use in ended event (avoids stale closures)
  const currentEpisodeRef = useRef<PodcastEpisode | null>(null);
  const currentFeedRef = useRef<PodcastFeed | null>(null);
  const listenedSecondsRef = useRef(0);
  const isFinishingRef = useRef(false);
  const playbackRateRef = useRef(playbackRate);
  const finalizedEpisodeIdRef = useRef<number | null>(null);
  const intendedPlayingRef = useRef(false);
  const playbackActiveRef = useRef(false);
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
  const [currentPlaybackQueueIndex, setCurrentPlaybackQueueIndex] =
    useState(-1);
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
    offlineEpisodesLoading,
    offlineEpisodesError,
    reloadOfflineEpisodes,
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
    currentFeedRef.current = currentFeed;
  }, [currentEpisode, currentFeed]);

  const publishCurrentTimeImmediate = useCallback(
    (time: number) => {
      playbackProgressStore.setCurrentTime(time);
    },
    [playbackProgressStore],
  );

  const publishCurrentTimeFromPlayback = useCallback(
    (time: number) => {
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
    },
    [playbackProgressStore],
  );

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

  const finalizeEpisodePlayback = useCallback(
    async (_reason: "ended" | "near-end") => {
      const audio = audioRef.current;
      const episode = currentEpisodeRef.current;
      if (!audio || !episode) return false;
      const runtimeCurrent = authService.captureRuntimeGuard();
      const requestId = audioSourceRequestIdRef.current;
      const playbackCurrent = () =>
        runtimeCurrent() && audioSourceRequestIdRef.current === requestId;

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

      // The media clock and finalize guard are the completion authority.
      setFinishedEpisodes((prev) => new Set([...prev, episode.id]));
      podcastActivity.playbackCompleted({
        sourceId: "web:podcast-provider",
        resource: podcastActivityResource(episode, currentFeedRef.current),
        positionSec: finalPosition,
        trigger: "native",
      });

      let progressEventSent = false;
      const notifyFinishedProgress = () => {
        if (progressEventSent || !runtimeCurrent()) return;
        progressEventSent = true;
        notifyContentProgressChanged({
          sourceType: "podcast",
          contentId: String(episode.id),
          status: "finished",
          origin: "web",
        });
      };

      // Retire the tracker before awaiting writes. Its end payload samples
      // this episode's clock, and a replacement must not end it as unfinished.
      const tracker = sessionTrackerRef.current;
      if (tracker) {
        sessionTrackerRef.current = null;
        setSessionId(null);
      }
      const activityEnd = tracker
        ?.end(true)
        .catch((error) => {
          reportWebActionFailure(error, {
            operation: "podcast.session.complete",
            severity: "warning",
          });
        })
        .finally(() => tracker.dispose());

      const saved = await savePositionLocal(
        episode.id,
        finalPosition,
        playbackRateRef.current,
        true,
        { desktopLocal: localOnlyMode, durationSeconds: dur || finalPosition },
      ).catch((error) => {
        reportWebActionFailure(error, {
          operation: "podcast.progress.local_completion_save",
          severity: "warning",
        });
        return undefined;
      });
      if (localOnlyMode) {
        // The sidecar is the primary cursor owner, not an optional sync.
        if (saved) notifyFinishedProgress();
        await activityEnd;
        return Boolean(saved) && playbackCurrent();
      }

      const reconcilePosition = async () => {
        try {
          if (!runtimeCurrent()) return;
          // Reconcile the exact saved timestamp, not a potentially newer
          // cursor from a replay of this episode.
          const local =
            saved ??
            (playbackCurrent() ? await getLocalPosition(episode.id) : null);
          if (!local || !runtimeCurrent() || (!saved && !playbackCurrent()))
            return;
          const result = await podcastApi.syncPosition(
            episode.id,
            {
              ...local,
              isFinished: true,
              duration: Math.round(dur || finalPosition),
            },
            { completion: true },
          );
          if (
            result?.success &&
            result.is_finished &&
            !result.conflict_resolved
          ) {
            notifyFinishedProgress();
          }
        } catch (error) {
          reportWebActionFailure(error, {
            operation: "podcast.progress.final_sync",
            severity: "warning",
          });
        }
      };

      if (desktopRuntime && saved) {
        notifyFinishedProgress();
        void reconcilePosition();
        return playbackCurrent();
      }

      await activityEnd;
      // Preserve the browser's existing activity notification fallback.
      if (tracker && !desktopRuntime) notifyFinishedProgress();
      await reconcilePosition();
      return playbackCurrent();
    },
    [
      desktopRuntime,
      localOnlyMode,
      playbackProgressStore,
      publishCurrentTimeImmediate,
    ],
  );

  useEffect(() => {
    finalizeEpisodePlaybackRef.current = finalizeEpisodePlayback;
  }, [finalizeEpisodePlayback]);

  const retireAudioElement = useCallback(() => {
    const audio = audioRef.current;
    audioRef.current = null;
    audioListenersRef.current?.abort();
    audioListenersRef.current = null;
    const pendingMetadata = pendingLoadedMetadataHandlerRef.current;
    if (audio && pendingMetadata)
      audio.removeEventListener("loadedmetadata", pendingMetadata);
    pendingLoadedMetadataHandlerRef.current = null;
    recentAudioRef.current?.dispose();
    recentAudioRef.current = null;
    if (audio) {
      if (!audio.paused) audio.pause();
      audio.src = "";
      audio.load();
      disposePodcastPlaybackAudioGraph(audio);
    }
    releaseOwnedAudioObjectUrl();
  }, [releaseOwnedAudioObjectUrl]);

  const failCurrentPlayback = useCallback(
    (failureReason: string | null) => {
      if (failureReason === INSECURE_PODCAST_AUDIO) {
        addToast(t("podcast:audioSecurity.message"), "error");
      }
      const wasActive = playbackActiveRef.current;
      playbackActiveRef.current = false;
      intendedPlayingRef.current = false;
      resumePendingRef.current = false;
      automaticRecoveryInFlightRef.current = false;
      audioSourceRequestIdRef.current += 1;
      if (wasActive) {
        const tracker = sessionTrackerRef.current;
        if (tracker) {
          void tracker.ingest("pause").catch((error) => {
            reportWebActionFailure(error, {
              operation: "podcast.session.failure_pause",
              severity: "warning",
            });
          });
        }
      }
      // Retire the transport before exposing Retry, keeping the progress store.
      retireAudioElement();
      audioOwnershipRef.current?.release();
      audioOwnershipRef.current = null;
      setRecentAudioIdentity(null);
      clearLiveCaptionAudioSource();
      setIsPlaying(false);
      setIsLoading(false);
      setPlaybackErrorEpisodeId(currentEpisodeRef.current?.id ?? null);
    },
    [addToast, t, clearLiveCaptionAudioSource, retireAudioElement],
  );

  useEffect(() => {
    playbackRecoveryFailureRef.current = failCurrentPlayback;
    return () => {
      if (playbackRecoveryFailureRef.current === failCurrentPlayback) {
        playbackRecoveryFailureRef.current = null;
      }
    };
  }, [failCurrentPlayback]);

  useEffect(
    () =>
      onDesktopPodcastMediaFailure(({ mediaUrl }) => {
        const audio = audioRef.current;
        if (!audio || audio.src !== mediaUrl) return;
        intendedPlayingRef.current = false;
        automaticRecoveryInFlightRef.current = false;
        dispatchPlaybackRecovery({
          type: "media-error",
          reason: INSECURE_PODCAST_AUDIO,
          positionSeconds: audio.currentTime || 0,
        });
      }),
    [dispatchPlaybackRecovery],
  );

  // Web Audio permanently owns a captured element's output path. Retire it
  // before a source change so direct non-CORS playback can use a fresh element.
  const createAudioElement = useCallback(() => {
    retireAudioElement();
    setRecentAudioIdentity(null);
    {
      audioRef.current = new Audio();
      audioRef.current.preload = "metadata";
      const element = audioRef.current;
      const listeners = new AbortController();
      audioListenersRef.current = listeners;
      const listen = (name: string, handler: () => void) => {
        element.addEventListener(
          name,
          () => {
            if (audioRef.current === element) handler();
          },
          { signal: listeners.signal },
        );
      };

      listen("play", () => {
        clipPausedPlayback.current = null;
        audioOwnershipRef.current = claimAudioWithActivity({
          audio: audioRef.current,
          kind: "podcast-normal",
          ownerId: "podcast-normal",
          stop: () => {
            intendedPlayingRef.current = false;
            playbackActiveRef.current = false;
            const ownedAudio = audioRef.current;
            if (ownedAudio && !ownedAudio.paused) ownedAudio.pause();
            setIsPlaying(false);
            setIsLoading(false);
          },
        });
        const audio = audioRef.current;
        if (audio) {
          publishCurrentTimeImmediate(audio.currentTime || 0);
          dispatchPlaybackRecovery({
            type: "play-requested",
            positionSeconds: audio.currentTime || 0,
          });
        }
        if (intendedPlayingRef.current) {
          setIsLoading(true);
        }
      });

      listen("playing", () => {
        const audio = audioRef.current;
        if (!audio || !intendedPlayingRef.current) return;

        const wasRecovering =
          automaticRecoveryInFlightRef.current ||
          getPlaybackRecoverySnapshot().phase === "recovering";
        playbackActiveRef.current = true;
        automaticRecoveryInFlightRef.current = false;
        dispatchPlaybackRecovery({
          type: "playing",
          positionSeconds: audio.currentTime || 0,
        });
        publishCurrentTimeImmediate(audio.currentTime || 0);
        setIsPlaying(true);
        setIsLoading(false);
        setPlaybackErrorEpisodeId(null);
        handleLiveCaptionPlaybackStarted(audio.currentTime || 0);
        const episode = currentEpisodeRef.current;
        if (episode) {
          podcastActivity.playbackStarted({
            sourceId: "web:podcast-provider",
            resource: podcastActivityResource(episode, currentFeedRef.current),
            positionSec: audio.currentTime || 0,
            trigger: wasRecovering ? "recovery" : "native",
          });
        }

        const tracker = sessionTrackerRef.current;
        if (tracker) {
          void tracker.ingest("manual").catch((error) => {
            reportWebActionFailure(error, {
              operation: "podcast.session.play",
              severity: "warning",
            });
          });
        }
      });

      listen("pause", () => {
        const audio = audioRef.current;
        if (!audio) return;

        playbackActiveRef.current = false;
        publishCurrentTimeImmediate(audio.currentTime || 0);
        setIsPlaying(false);
        handleLiveCaptionPlaybackPaused(
          audio.currentTime || 0,
          isFinishingRef.current,
        );

        const userInitiatedPause = userPauseInFlightRef.current;
        userPauseInFlightRef.current = false;
        const episode = currentEpisodeRef.current;
        if (episode && !isFinishingRef.current && !audio.ended) {
          podcastActivity.playbackPaused({
            sourceId: "web:podcast-provider",
            resource: podcastActivityResource(episode, currentFeedRef.current),
            positionSec: audio.currentTime || 0,
            trigger: automaticRecoveryInFlightRef.current
              ? "recovery"
              : userInitiatedPause
                ? "explicit"
                : "native",
          });
        }

        if (!automaticRecoveryInFlightRef.current) {
          dispatchPlaybackRecovery({
            type: "paused",
            positionSeconds: audio.currentTime || 0,
          });
        }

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

      const handlePlaybackBuffering = (eventName: "waiting" | "stalled") => {
        const audio = audioRef.current;
        const wasActive = playbackActiveRef.current;
        playbackActiveRef.current = false;
        setIsPlaying(false);
        if (intendedPlayingRef.current) {
          setIsLoading(true);
          const phase = getPlaybackRecoverySnapshot().phase;
          // Native waiting/stalled can also precede first playback. Keep the
          // startup budget and the admitted resume cursor in that case.
          if (phase !== "loading" && phase !== "recovering") {
            dispatchPlaybackRecovery({
              type: "buffering",
              positionSeconds: audio?.currentTime || 0,
            });
          }
        }
        if (!audio || !wasActive) return;

        handleLiveCaptionPlaybackPaused(audio.currentTime || 0, false);
        const tracker = sessionTrackerRef.current;
        if (tracker) {
          void tracker.ingest("manual").catch((error) => {
            reportWebActionFailure(error, {
              operation:
                eventName === "waiting"
                  ? "podcast.session.buffering_wait"
                  : "podcast.session.buffering_stall",
              severity: "warning",
            });
          });
        }
      };

      listen("waiting", () => {
        handlePlaybackBuffering("waiting");
      });

      listen("stalled", () => {
        handlePlaybackBuffering("stalled");
      });

      listen("canplay", () => {
        if (!intendedPlayingRef.current) {
          setIsLoading(false);
        }
      });

      listen("loadedmetadata", () => {
        const audio = audioRef.current;
        if (!audio) return;
        playbackProgressStore.setDuration(audio.duration);
        publishCurrentTimeImmediate(audio.currentTime || 0);
        if (!intendedPlayingRef.current) {
          setIsLoading(false);
        }
      });

      listen("timeupdate", () => {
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
            dispatchPlaybackRecovery({
              type: "progress",
              positionSeconds: time,
            });
          }
          handleLiveCaptionTimeUpdate(time, audio.paused);

          // Fallback completion detection for browsers/devices that miss
          // `ended`. Only active playback may complete from the five-second
          // threshold; paused seeks and interruptions remain unfinished.
          if (
            isPodcastPlaybackNearCompletion(time, dur) &&
            !audio.paused &&
            playbackActiveRef.current &&
            !isFinishingRef.current
          ) {
            const didFinalize =
              await finalizeEpisodePlaybackRef.current?.("near-end");
            if (didFinalize) {
              await playNextInQueueRef.current?.();
            }
          }
        })();
      });

      listen("ended", () => {
        void (async () => {
          intendedPlayingRef.current = false;
          playbackActiveRef.current = false;
          automaticRecoveryInFlightRef.current = false;
          resumePendingRef.current = false;
          dispatchPlaybackRecovery({ type: "ended" });
          setIsPlaying(false);

          const didFinalize =
            await finalizeEpisodePlaybackRef.current?.("ended");
          if (didFinalize) {
            await playNextInQueueRef.current?.();
          }
        })();
      });

      listen("error", () => {
        const audio = audioRef.current;
        if (!audio) return;
        // Ignore error when src is empty (cleanup triggers this)
        if (!audio.src || audio.src === window.location.href) return;
        if (
          getPlaybackRecoverySnapshot().failureReason === INSECURE_PODCAST_AUDIO
        )
          return;
        const wasActive = playbackActiveRef.current;
        const mediaErrorCode = audio.error?.code ?? null;
        reportWebActionFailure(
          {
            code:
              mediaErrorCode === null
                ? "media_error_unknown"
                : `media_error_${mediaErrorCode}`,
          },
          { operation: "podcast.audio.playback" },
        );

        const recoverySnapshotBefore = getPlaybackRecoverySnapshot();
        const recoverySnapshot = dispatchPlaybackRecovery({
          type: isRecoverablePodcastMediaError(mediaErrorCode)
            ? "network-error"
            : "media-error",
          positionSeconds: audio.currentTime || 0,
        });
        if (
          recoverySnapshot === recoverySnapshotBefore ||
          audioRef.current !== audio
        ) {
          return;
        }

        playbackActiveRef.current = false;
        setIsPlaying(false);
        if (pendingLoadedMetadataHandlerRef.current) {
          audio.removeEventListener(
            "loadedmetadata",
            pendingLoadedMetadataHandlerRef.current,
          );
          pendingLoadedMetadataHandlerRef.current = null;
        }
        resumePendingRef.current = false;
        clearLiveCaptionAudioSource();
        releaseOwnedAudioObjectUrl();
        const shouldContinueRecovery =
          recoverySnapshot.failureReason === null &&
          (recoverySnapshot.phase === "recovering" ||
            automaticRecoveryInFlightRef.current);
        if (shouldContinueRecovery) {
          automaticRecoveryInFlightRef.current = true;
          intendedPlayingRef.current = true;
          setIsLoading(true);
          setPlaybackErrorEpisodeId(null);
        } else {
          automaticRecoveryInFlightRef.current = false;
          intendedPlayingRef.current = false;
          setIsLoading(false);
          setPlaybackErrorEpisodeId(currentEpisodeRef.current?.id ?? null);
        }

        if (wasActive) {
          const tracker = sessionTrackerRef.current;
          if (tracker) {
            void tracker.ingest("pause").catch((error) => {
              reportWebActionFailure(error, {
                operation: "podcast.session.error_pause",
                severity: "warning",
              });
            });
          }
        }
      });
    }

    return audioRef.current!;
  }, [
    clearLiveCaptionAudioSource,
    dispatchPlaybackRecovery,
    getPlaybackRecoverySnapshot,
    handleLiveCaptionPlaybackPaused,
    handleLiveCaptionPlaybackStarted,
    handleLiveCaptionTimeUpdate,
    playbackProgressStore,
    publishCurrentTimeFromPlayback,
    publishCurrentTimeImmediate,
    releaseOwnedAudioObjectUrl,
    retireAudioElement,
  ]);

  useEffect(() => {
    if (!audioRef.current) createAudioElement();
    return () => {
      intendedPlayingRef.current = false;
      playbackActiveRef.current = false;
      resumePendingRef.current = false;
      retireAudioElement();
    };
  }, [createAudioElement, retireAudioElement]);

  const checkpointPausedSeek = useCallback(
    (audio: HTMLAudioElement) => {
      const episode = currentEpisodeRef.current;
      if (
        !desktopRuntime ||
        !episode ||
        !audio.paused ||
        intendedPlayingRef.current ||
        !Number.isFinite(audio.currentTime) ||
        !Number.isFinite(audio.duration)
      ) {
        return;
      }
      void savePositionLocal(
        episode.id,
        audio.currentTime,
        audio.playbackRate,
        false,
        {
          desktopLocal: localOnlyMode,
          durationSeconds: audio.duration,
          syncOnSave: true,
        },
      ).catch((error) => {
        reportWebActionFailure(error, {
          operation: "podcast.progress.seek_save",
          severity: "warning",
        });
      });
    },
    [desktopRuntime, localOnlyMode],
  );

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
      if (audioRef.current !== audio) return;
      resumePendingRef.current = false;
      setIsLoading(false);
    } catch (error) {
      if (audioRef.current !== audio) return;
      reportWebActionFailure(error, {
        operation: "podcast.audio.auto_resume",
        severity: "warning",
      });
    }
  }, []);

  useEffect(() => {
    const handleVisibilityChange = () => {
      dispatchPlaybackRecovery({
        type: "visibility-changed",
        hidden: document.visibilityState !== "visible",
      });
      if (document.visibilityState === "visible") {
        void tryResumeInterruptedPlayback();
      }
    };

    const handlePageShow = () => {
      dispatchPlaybackRecovery({
        type: "visibility-changed",
        hidden: false,
      });
      void tryResumeInterruptedPlayback();
    };

    handleVisibilityChange();
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pageshow", handlePageShow);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("pageshow", handlePageShow);
    };
  }, [dispatchPlaybackRecovery, tryResumeInterruptedPlayback]);

  useEffect(() => {
    if (typeof navigator === "undefined" || !("mediaSession" in navigator)) {
      return;
    }

    if (audioOwner.kind !== "podcast-normal") return;
    const isOwner = () =>
      webAudioOwnership.getSnapshot().generation === audioOwner.generation;
    const mediaSession = navigator.mediaSession;

    const setActionHandlerSafely = (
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
      if (
        playbackRecoveryControllerRef.current?.getSnapshot().failureReason ===
        INSECURE_PODCAST_AUDIO
      )
        return;
      if (playbackErrorEpisodeId === currentEpisode.id) {
        retryCurrentPlaybackRef.current?.();
        return;
      }
      const audio = audioRef.current;
      if (!audio) return;
      intendedPlayingRef.current = true;
      resumePendingRef.current = false;
      dispatchPlaybackRecovery({
        type: "play-requested",
        positionSeconds: audio.currentTime || 0,
      });
      void audio.play().catch((error) => {
        if (audioRef.current !== audio || !intendedPlayingRef.current) return;
        intendedPlayingRef.current = false;
        setIsPlaying(false);
        setIsLoading(false);
        dispatchPlaybackRecovery({
          type: "media-error",
          positionSeconds: audio.currentTime || 0,
        });
        reportWebActionFailure(error, {
          operation: "podcast.audio.media_session_play",
        });
      });
    });

    setActionHandlerSafely("pause", () => {
      const audio = audioRef.current;
      if (!audio) return;
      userPauseInFlightRef.current = true;
      intendedPlayingRef.current = false;
      resumePendingRef.current = false;
      automaticRecoveryInFlightRef.current = false;
      dispatchPlaybackRecovery({
        type: "paused",
        positionSeconds: audio.currentTime || 0,
      });
      audio.pause();
    });

    setActionHandlerSafely("seekbackward", () => {
      const audio = audioRef.current;
      if (!audio) return;
      const next = Math.max(0, (audio.currentTime || 0) - 15);
      audio.currentTime = next;
      publishCurrentTimeImmediate(next);
      checkpointPausedSeek(audio);
    });

    setActionHandlerSafely("seekforward", () => {
      const audio = audioRef.current;
      if (!audio) return;
      const dur = Number.isFinite(audio.duration) ? audio.duration : Infinity;
      const next = Math.max(0, Math.min(dur, (audio.currentTime || 0) + 30));
      audio.currentTime = next;
      publishCurrentTimeImmediate(next);
      checkpointPausedSeek(audio);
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
    checkpointPausedSeek,
    dispatchPlaybackRecovery,
    isPlaying,
    playbackErrorEpisodeId,
    currentFeed?.image_url,
    currentFeed?.artwork,
    audioOwner,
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

    let active = true;
    const isCurrent = authService.captureRuntimeGuard();
    // 1. High-frequency Local Save (1s)
    const localSaveInterval = setInterval(() => {
      if (
        active &&
        isCurrent() &&
        isPlaying &&
        !isFinishingRef.current &&
        audioRef.current
      ) {
        const position = audioRef.current.currentTime;
        savePositionLocal(currentEpisode.id, position, playbackRate, false, {
          desktopLocal: localOnlyMode,
          periodic: true,
          durationSeconds: Number.isFinite(audioRef.current.duration)
            ? audioRef.current.duration
            : null,
        }).catch((error) => {
          reportWebActionFailure(error, {
            operation: "podcast.progress.local_save",
            severity: "warning",
          });
        });
      }
    }, 1000);

    // 2. Session activity is committed on the shared 15-second cadence.
    const sessionHeartbeatInterval = setInterval(() => {
      if (isPlaying && sessionTrackerRef.current) {
        void sessionTrackerRef.current.ingest("heartbeat").catch((error) => {
          reportWebActionFailure(error, {
            operation: "podcast.session.heartbeat",
            severity: "warning",
          });
        });
      }
    }, PODCAST_SESSION_HEARTBEAT_MS);

    // 3. Keep the resume cursor responsive without increasing activity writes.
    const cloudSyncInterval = setInterval(async () => {
      if (localOnlyMode) {
        return;
      }
      if (active && isCurrent() && isPlaying && !isFinishingRef.current) {
        try {
          const localPos = await getLocalPosition(currentEpisode.id);
          if (localPos && active && isCurrent() && !isFinishingRef.current) {
            podcastApi
              .syncPosition(
                currentEpisode.id,
                {
                  position: localPos.position,
                  timestamp: localPos.timestamp,
                  deviceId: localPos.deviceId,
                  deviceType: localPos.deviceType,
                  playbackRate: localPos.playbackRate,
                  isFinished: localPos.isFinished || false,
                  duration: Math.round(audioRef.current?.duration || 0),
                },
                { periodic: true },
              )
              .catch((error) => {
                reportWebActionFailure(error, {
                  operation: "podcast.progress.cloud_sync",
                  severity: "warning",
                });
              });
          }
        } catch (error) {
          reportWebActionFailure(error, {
            operation: "podcast.progress.local_read_for_sync",
            severity: "warning",
          });
        }
      }
    }, 5_000);

    // Save on pause (Immediate Local + Sync)
    const pauseAudio = audioRef.current;
    const handlePause = async () => {
      if (
        pauseAudio &&
        pauseAudio === audioRef.current &&
        !isFinishingRef.current
      ) {
        const pos = pauseAudio.currentTime;
        const dur = pauseAudio.duration;

        if (sessionTrackerRef.current) {
          void sessionTrackerRef.current
            .ingest("pause", false)
            .catch((error) => {
              reportWebActionFailure(error, {
                operation: "podcast.session.pause",
                severity: "warning",
              });
            });
        }

        try {
          await savePositionLocal(currentEpisode.id, pos, playbackRate, false, {
            desktopLocal: localOnlyMode,
            durationSeconds: Number.isFinite(dur) ? dur : null,
          });
        } catch (error) {
          reportWebActionFailure(error, {
            operation: "podcast.progress.pause_local_save",
            severity: "warning",
          });
          return;
        }
        if (!localOnlyMode) {
          try {
            const localPos = await getLocalPosition(currentEpisode.id);
            if (localPos) {
              podcastApi
                .syncPosition(currentEpisode.id, {
                  ...localPos,
                  duration: Math.round(dur),
                })
                .catch((error) => {
                  reportWebActionFailure(error, {
                    operation: "podcast.progress.pause_sync",
                    severity: "warning",
                  });
                });
            }
          } catch (error) {
            reportWebActionFailure(error, {
              operation: "podcast.progress.pause_local_read",
              severity: "warning",
            });
          }
        }
      }
    };

    // Best-effort final flush. Browser termination may interrupt an async
    // local commit; normal heartbeat and hidden flushes provide earlier commits.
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

    pauseAudio?.addEventListener("pause", handlePause, {
      signal: audioListenersRef.current?.signal,
    });
    window.addEventListener("beforeunload", handleBeforeUnload);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("pagehide", handlePageHide);

    return () => {
      active = false;
      clearInterval(localSaveInterval);
      clearInterval(sessionHeartbeatInterval);
      clearInterval(cloudSyncInterval);
      pauseAudio?.removeEventListener("pause", handlePause);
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
      feed: PodcastFeed | null,
      startPosition: number | null = null,
      queue: PlaybackQueueItem[] | null = null,
      playbackContext?: PodcastPlaybackContext,
      options: PlayEpisodeOptions = {},
    ) => {
      if (!episode || !Number.isSafeInteger(episode.id) || episode.id <= 0)
        return;
      const audioSourceRequestId = ++audioSourceRequestIdRef.current;
      const runtimeIsCurrent = authService.captureRuntimeGuard();
      const isCurrentRequest = () =>
        runtimeIsCurrent() &&
        audioSourceRequestId === audioSourceRequestIdRef.current;

      if (!options.preserveRecoveryAttempt && isCurrentRequest()) {
        learningAttemptRef.current?.dispose();
        learningAttemptRef.current = webUsageActivity.beginAttempt(
          "podcast",
          authService.captureLocalAdmissionGuard(),
        );
      }
      const activeAudio = audioRef.current;
      if (activeAudio && !activeAudio.paused) {
        activeAudio.pause();
      }
      recentAudioRef.current?.dispose();
      recentAudioRef.current = null;
      setRecentAudioIdentity(null);
      playbackActiveRef.current = false;
      setIsPlaying(false);
      let effectiveQueue = queue;
      let effectivePlaybackContext: PodcastPlaybackContext =
        playbackContext ?? {
          mode: "single",
        };

      setIsLoading(true);
      setPlaybackErrorEpisodeId(null);
      intendedPlayingRef.current = true;
      resumePendingRef.current = false;
      userPauseInFlightRef.current = false;
      if (!options.preserveRecoveryAttempt) {
        isFinishingRef.current = false;
        finalizedEpisodeIdRef.current = null;
      }

      // A transport recovery stays inside the current learning session. A
      // deliberate episode load still closes the previous session normally.
      const previousTracker = sessionTrackerRef.current;
      if (previousTracker && !options.preserveRecoveryAttempt) {
        sessionTrackerRef.current = null;
        void previousTracker
          .end(false)
          .catch((error) => {
            reportWebActionFailure(error, {
              operation: "podcast.session.previous_end",
              severity: "warning",
            });
          })
          .finally(() => previousTracker.dispose());
      }

      // Set the retry target before arming the attempt, even if lookup stalls.
      currentEpisodeRef.current = episode;
      currentFeedRef.current = feed;
      setCurrentEpisode(episode);
      setCurrentFeed(feed);
      if (!options.preserveRecoveryAttempt) {
        lastPlaybackCurrentTimeStateUpdateMsRef.current =
          Number.NEGATIVE_INFINITY;
        playbackProgressStore.reset();
        publishCurrentTimeImmediate(Math.max(0, startPosition ?? 0));
        dispatchPlaybackRecovery({
          type: "episode-started",
          positionSeconds: Math.max(0, startPosition ?? 0),
        });
        listenedSecondsRef.current = 0;
        activeListeningSinceRef.current = null;
        finalizedEpisodeIdRef.current = null;
      }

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

      let resumePosition = startPosition ?? 0;
      let resumeIsFinished = Boolean(episode.is_finished);
      const previousAudio = audioRef.current;
      const audio =
        previousAudio &&
        !previousAudio.src &&
        !hasPodcastPlaybackAudioGraph(previousAudio)
          ? previousAudio
          : createAudioElement();
      if (!audio) {
        intendedPlayingRef.current = false;
        automaticRecoveryInFlightRef.current = false;
        setIsLoading(false);
        dispatchPlaybackRecovery({
          type: "media-error",
          positionSeconds: resumePosition,
        });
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
        if (!isCurrentRequest()) return;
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
        // Seek to resume position
        if (resumePosition > 0) {
          audio.currentTime = resumePosition;
          publishCurrentTimeImmediate(audio.currentTime || resumePosition);
          // Wait a tick for seek to complete
          await new Promise((resolve) => setTimeout(resolve, 100));
        } else {
          publishCurrentTimeImmediate(audio.currentTime || 0);
        }

        if (!isCurrentRequest()) return;
        // Session activity is persisted by the scoped local owner in both
        // Remote and Local-Only. Resume position keeps its existing owner.
        if (!options.preserveRecoveryAttempt || !sessionTrackerRef.current) {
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
                  isPlaying: playbackActiveRef.current,
                };
              },
            });
            sessionTrackerRef.current = tracker;

            const started = await tracker.start();
            if (!isCurrentRequest()) return;
            setSessionId(started.session_id);
          } catch (error) {
            if (!isCurrentRequest()) return;
            sessionTrackerRef.current = null;
            setSessionId(null);
            reportWebActionFailure(error, {
              operation: "podcast.session.start",
              severity: "warning",
            });
          }
        }

        // Apply playback rate
        if (playbackRate !== 1) {
          audio.playbackRate = playbackRate;
        }

        if (!intendedPlayingRef.current) {
          setIsLoading(false);
          return;
        }

        // Play
        try {
          await audio.play();
          if (isCurrentRequest())
            trackEvent(buildPodcastPlayPauseEvent(episode.id, "play"));
        } catch (error) {
          if (!isCurrentRequest() || !intendedPlayingRef.current) return;
          intendedPlayingRef.current = false;
          automaticRecoveryInFlightRef.current = false;
          resumePendingRef.current = false;
          setIsPlaying(false);
          setIsLoading(false);
          setPlaybackErrorEpisodeId(episode.id);
          dispatchPlaybackRecovery({
            type: "media-error",
            positionSeconds: audio.currentTime || resumePosition,
          });
          reportWebActionFailure(error, {
            operation: "podcast.audio.play",
          });
        }
      };

      try {
        await prepareLiveCaptionsForEpisode(episode.id);
        if (!isCurrentRequest()) return;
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
        if (!audioSrc) throw new Error("Podcast audio source is unavailable");
        const ownedObjectUrl =
          resolvedSource.ownedObjectUrl ??
          ((resolvedSource.source === "cache" ||
            resolvedSource.source === "desktop-file") &&
          audioSrc.startsWith("blob:")
            ? audioSrc
            : null);
        if (startPosition === null && isCurrentRequest()) {
          try {
            // Give the server a chance to reconcile, but don't hold a
            // confirmed local file behind the streaming startup deadline.
            const { position, isFinished } = await getLatestPosition(
              episode.id,
              {
                desktopLocal: localOnlyMode,
                ...(!localOnlyMode && resolvedSource.source === "desktop-file"
                  ? { serverDeadlineMs: 1_000 }
                  : {}),
              },
            );
            resumePosition = position || 0;
            resumeIsFinished = Boolean(isFinished || episode.is_finished);
          } catch (error) {
            reportWebActionFailure(error, {
              operation: "podcast.progress.resume_load",
              severity: "warning",
            });
          }
        }
        if (!isCurrentRequest()) {
          revokeOwnedAudioObjectUrl(ownedObjectUrl);
          resolvedSource.release?.();
          return;
        }
        setLiveCaptionAudioSource(resolvedSource.source, audioSrc);

        // MediaElementAudioSourceNode silences cross-origin media unless the
        // element entered CORS mode before src was assigned. Desktop streams
        // opt into CORS so the Live CC Web Audio fallback cannot mute playback.
        const canCapture = resolvedSource.source !== "remote";
        audio.crossOrigin = canCapture ? "anonymous" : null;
        if (
          canCapture &&
          typeof AudioContext !== "undefined" &&
          typeof AudioWorkletNode !== "undefined"
        ) {
          try {
            const capture = new RecentPodcastAudio(audio);
            recentAudioRef.current = capture;
            setRecentAudioIdentity(`${episode.id}:${audioSourceRequestId}`);
            void capture.ready.catch(() => undefined);
          } catch {
            // Playback remains available when capture isn't supported.
          }
        }

        // Listen before assigning src, but only once the source and resume
        // point are ready, so old media events cannot start this episode.
        pendingLoadedMetadataHandlerRef.current = handleLoaded;
        audio.addEventListener("loadedmetadata", handleLoaded, { once: true });
        replaceOwnedAudioObjectUrl(ownedObjectUrl, resolvedSource.release);
        userPauseInFlightRef.current = true;
        publishCurrentTimeImmediate(resumePosition);
        dispatchPlaybackRecovery({
          type: "recovery-source-assigned",
          positionSeconds: resumePosition,
        });
        audio.src = audioSrc;
        audio.load();
      } catch (error) {
        if (!isCurrentRequest()) return;
        if (pendingLoadedMetadataHandlerRef.current) {
          audio.removeEventListener(
            "loadedmetadata",
            pendingLoadedMetadataHandlerRef.current,
          );
          pendingLoadedMetadataHandlerRef.current = null;
        }
        intendedPlayingRef.current = false;
        automaticRecoveryInFlightRef.current = false;
        resumePendingRef.current = false;
        setIsPlaying(false);
        setIsLoading(false);
        setPlaybackErrorEpisodeId(episode.id);
        markLiveCaptionAudioSourceUnavailable();
        audio.src = "";
        releaseOwnedAudioObjectUrl();
        dispatchPlaybackRecovery({
          type: "media-error",
          reason: isInsecurePodcastAudioError(error)
            ? INSECURE_PODCAST_AUDIO
            : undefined,
          positionSeconds: resumePosition,
        });
        reportWebActionFailure(error, {
          operation: "podcast.audio.source_resolve",
        });
      }
    },
    [
      clearPlaybackQueue,
      createAudioElement,
      localOnlyMode,
      markLiveCaptionAudioSourceUnavailable,
      playbackProgressStore,
      dispatchPlaybackRecovery,
      playbackRate,
      prepareLiveCaptionsForEpisode,
      publishCurrentTimeImmediate,
      releaseOwnedAudioObjectUrl,
      replaceOwnedAudioObjectUrl,
      revokeOwnedAudioObjectUrl,
      setLiveCaptionAudioSource,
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
          await playEpisode(
            nextItem.episode,
            nextItem.feed,
            null,
            null,
            context,
          );
        }
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "podcast.queue.next",
        });
        addToast(t("podcast:player.nextUnavailableNotice"), "warning");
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
      reportWebActionFailure(error, {
        operation: "podcast.queue.next",
      });
      addToast(t("podcast:player.nextUnavailableNotice"), "warning");
      clearPlaybackQueue();
    }
  }, [addToast, clearPlaybackQueue, localOnlyMode, playEpisode, t]);

  useEffect(() => {
    playNextInQueueRef.current = playNextInQueue;
  }, [playNextInQueue]);

  const retryCurrentPlayback = useCallback(
    (recoveryRequest?: PodcastPlaybackRecoveryRequest) => {
      if (
        playbackRecoveryControllerRef.current?.getSnapshot().failureReason ===
        INSECURE_PODCAST_AUDIO
      )
        return;
      const episode = currentEpisodeRef.current;
      const feed = currentFeedRef.current;
      if (!episode) {
        automaticRecoveryInFlightRef.current = false;
        dispatchPlaybackRecovery({
          type: "media-error",
          positionSeconds: recoveryRequest?.positionSeconds ?? 0,
        });
        return;
      }

      const isAutomaticRecovery = recoveryRequest?.automatic === true;
      automaticRecoveryInFlightRef.current = isAutomaticRecovery;

      const resumePosition =
        recoveryRequest?.positionSeconds ??
        playbackProgressStore.getSnapshot().currentTime;

      if (!isAutomaticRecovery) {
        dispatchPlaybackRecovery({
          type: "manual-retry",
          positionSeconds: resumePosition,
        });
      }

      setIsLoading(true);
      void playEpisode(
        episode,
        feed,
        resumePosition,
        playbackQueueRef.current,
        playbackContextRef.current,
        { preserveRecoveryAttempt: isAutomaticRecovery },
      ).catch((error) => {
        automaticRecoveryInFlightRef.current = false;
        setIsLoading(false);
        dispatchPlaybackRecovery({
          type: "media-error",
          positionSeconds: resumePosition,
        });
        reportWebActionFailure(error, {
          operation: "podcast.playback.retry",
        });
      });
    },
    [playEpisode, playbackProgressStore, dispatchPlaybackRecovery],
  );

  useEffect(() => {
    retryCurrentPlaybackRef.current = retryCurrentPlayback;
    return () => {
      if (retryCurrentPlaybackRef.current === retryCurrentPlayback) {
        retryCurrentPlaybackRef.current = null;
      }
    };
  }, [retryCurrentPlayback]);

  const pause = useCallback(() => {
    clipPausedPlayback.current = null;
    const audio = audioRef.current;
    const wasActive = Boolean(
      audio && (!audio.paused || intendedPlayingRef.current),
    );

    intendedPlayingRef.current = false;
    playbackActiveRef.current = false;
    automaticRecoveryInFlightRef.current = false;
    resumePendingRef.current = false;
    dispatchPlaybackRecovery({
      type: "paused",
      positionSeconds: audio?.currentTime || 0,
    });
    setIsPlaying(false);
    setIsLoading(false);

    if (audio && !audio.paused) {
      userPauseInFlightRef.current = true;
      audio.pause();
    }

    if (wasActive) {
      trackEvent(
        buildPodcastPlayPauseEvent(currentEpisodeRef.current?.id, "pause"),
      );
    }
  }, [dispatchPlaybackRecovery]);

  // Toggle play/pause
  const togglePlayPause = useCallback(() => {
    if (
      playbackRecoveryControllerRef.current?.getSnapshot().failureReason ===
      INSECURE_PODCAST_AUDIO
    )
      return;
    if (playbackErrorEpisodeId === currentEpisode?.id) {
      retryCurrentPlayback();
      return;
    }

    const audio = audioRef.current;
    if (!audio) return;
    if (!audio.paused || isLoading) {
      pause();
    } else {
      intendedPlayingRef.current = true;
      resumePendingRef.current = false;
      setIsLoading(true);
      dispatchPlaybackRecovery({
        type: "play-requested",
        positionSeconds: audio.currentTime || 0,
      });
      audio
        .play()
        .then(() => {
          if (audioRef.current === audio)
            trackEvent(buildPodcastPlayPauseEvent(currentEpisode?.id, "play"));
        })
        .catch((error) => {
          if (audioRef.current !== audio || !intendedPlayingRef.current) return;
          intendedPlayingRef.current = false;
          setIsPlaying(false);
          setIsLoading(false);
          setPlaybackErrorEpisodeId(currentEpisode?.id ?? null);
          dispatchPlaybackRecovery({
            type: "media-error",
            positionSeconds: audio.currentTime || 0,
          });
          reportWebActionFailure(error, {
            operation: "podcast.playback.toggle",
          });
        });
    }
  }, [
    currentEpisode?.id,
    isLoading,
    pause,
    playbackErrorEpisodeId,
    dispatchPlaybackRecovery,
    retryCurrentPlayback,
  ]);

  const resumeLoadedEpisode = useCallback(
    (episodeId: number) => {
      const audio = audioRef.current;
      if (
        currentEpisodeRef.current?.id !== episodeId ||
        playbackErrorEpisodeId === episodeId ||
        !audio?.src ||
        !audio.readyState ||
        audio.ended
      )
        return false;
      if (audio.paused && !intendedPlayingRef.current && !isLoading)
        togglePlayPause();
      return true;
    },
    [isLoading, playbackErrorEpisodeId, togglePlayPause],
  );

  const closeRecentClip = useCallback(() => {
    const paused = clipPausedPlayback.current;
    clearRecentClip();
    if (paused?.isCurrent()) resumeLoadedEpisode(paused.episodeId);
  }, [clearRecentClip, resumeLoadedEpisode]);
  const recentTranscription = {
    ...clip,
    transcribe: transcribeRecentClip,
    clear: clearRecentClip,
    close: closeRecentClip,
  };

  // Seek to position
  const seek = useCallback(
    (seconds: number) => {
      if (audioRef.current) {
        clipPausedPlayback.current = null;
        const previousTime = Math.max(0, audioRef.current.currentTime || 0);
        const nextTime = Math.max(0, seconds);
        audioRef.current.currentTime = nextTime;
        publishCurrentTimeImmediate(nextTime);
        if (currentEpisode && nextTime + 0.5 < previousTime) {
          mediaActivity.playbackRewound({
            sourceId: "web:podcast-provider",
            resource: podcastActivityResource(currentEpisode, currentFeed),
            fromSec: previousTime,
            toSec: audioRef.current.currentTime,
            trigger: "seek",
            triggerDetail: "podcast_progress_seek",
          });
        }
        if (!audioRef.current.paused) {
          dispatchPlaybackRecovery({
            type: "progress",
            positionSeconds: nextTime,
          });
        }
        handleLiveCaptionSeek(nextTime, audioRef.current.paused);
        checkpointPausedSeek(audioRef.current);
        trackEvent({
          event_name: "podcast_seek",
          module: "podcast",
          action: "seek",
          source_type: "podcast",
          content_id: currentEpisode ? String(currentEpisode.id) : undefined,
          position_seconds: nextTime,
        });
      }
    },
    [
      currentEpisode,
      currentFeed,
      handleLiveCaptionSeek,
      dispatchPlaybackRecovery,
      publishCurrentTimeImmediate,
      checkpointPausedSeek,
    ],
  );

  // Skip forward/backward
  const skip = useCallback(
    (seconds: number) => {
      if (audioRef.current) {
        clipPausedPlayback.current = null;
        const previousTime = Math.max(0, audioRef.current.currentTime || 0);
        const nextTime = Math.max(
          0,
          Math.min(
            audioRef.current.duration,
            audioRef.current.currentTime + seconds,
          ),
        );
        audioRef.current.currentTime = nextTime;
        publishCurrentTimeImmediate(nextTime);
        if (currentEpisode && nextTime + 0.5 < previousTime) {
          mediaActivity.playbackRewound({
            sourceId: "web:podcast-provider",
            resource: podcastActivityResource(currentEpisode, currentFeed),
            fromSec: previousTime,
            toSec: audioRef.current.currentTime,
            trigger: "skip",
            triggerDetail: "podcast_skip_backward",
          });
        }
        if (!audioRef.current.paused) {
          dispatchPlaybackRecovery({
            type: "progress",
            positionSeconds: nextTime,
          });
        }
        handleLiveCaptionSeek(nextTime, audioRef.current.paused);
        checkpointPausedSeek(audioRef.current);
      }
    },
    [
      currentEpisode,
      currentFeed,
      handleLiveCaptionSeek,
      dispatchPlaybackRecovery,
      publishCurrentTimeImmediate,
      checkpointPausedSeek,
    ],
  );

  // Set playback rate
  const setPlaybackRate = useCallback(
    (rate: number) => {
      const audio = audioRef.current;
      if (audio) {
        audio.playbackRate = rate;
      }
      setPlaybackRateState(rate);
      if (audio && currentEpisode) {
        podcastActivity.playbackRateChanged({
          sourceId: "web:podcast-provider",
          resource: podcastActivityResource(currentEpisode, currentFeed),
          rate: audio.playbackRate,
        });
      }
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
    [currentEpisode, currentFeed, updateSetting],
  );

  useAssistantPlayback(
    "web:podcast-provider",
    currentEpisode ? String(currentEpisode.id) : null,
    {
      observe: () => {
        const audio = audioRef.current;
        return {
          ready:
            !!audio?.readyState &&
            Number.isFinite(audio.duration) &&
            playbackErrorEpisodeId !== currentEpisode?.id,
          playing: !!audio && !audio.paused && !audio.ended,
          position: audio?.currentTime ?? 0,
          duration: audio?.duration ?? 0,
          speed: audio?.playbackRate ?? 1,
        };
      },
      play: () => {
        if (currentEpisode) resumeLoadedEpisode(currentEpisode.id);
      },
      pause,
      seek,
      rate: setPlaybackRate,
    },
  );

  // Stop and cleanup
  const stop = useCallback(async () => {
    clipPausedPlayback.current = null;
    recentAudioRef.current?.dispose();
    recentAudioRef.current = null;
    setRecentAudioIdentity(null);
    learningAttemptRef.current?.dispose();
    learningAttemptRef.current = null;
    audioSourceRequestIdRef.current += 1;
    audioOwnershipRef.current?.release();
    audioOwnershipRef.current = null;
    automaticRecoveryInFlightRef.current = false;
    dispatchPlaybackRecovery({ type: "reset" });
    await resetLiveCaptions();

    if (sessionTrackerRef.current) {
      try {
        await sessionTrackerRef.current.end(false);
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "podcast.session.stop",
          severity: "warning",
        });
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
    playbackActiveRef.current = false;
    setIsPlaying(false);
    setIsLoading(false);
    setSessionId(null);
    playbackProgressStore.reset();
    setPlaybackErrorEpisodeId(null);
    listenedSecondsRef.current = 0;
    activeListeningSinceRef.current = null;
    clearPlaybackQueue();
    playbackContextRef.current = { mode: "single" };
    setCurrentPlaybackContext({ mode: "single" });
  }, [
    clearPlaybackQueue,
    playbackProgressStore,
    dispatchPlaybackRecovery,
    releaseOwnedAudioObjectUrl,
    resetLiveCaptions,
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
      playbackPhase,
      playbackFailureCode,
      isPlaying,
      isLoading,
      playbackRate,

      // Download State
      downloadState,
      offlineEpisodes,
      offlineEpisodesLoading,
      offlineEpisodesError,
      reloadOfflineEpisodes,
      storageInfo,
      finishedEpisodes,
      liveCaptions,
      recentTranscription,

      // Playback Actions
      playEpisode,
      resumeLoadedEpisode,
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
      recentTranscription,
      offlineEpisodes,
      offlineEpisodesLoading,
      offlineEpisodesError,
      reloadOfflineEpisodes,
      pause,
      playEpisode,
      playbackErrorEpisodeId,
      playbackPhase,
      playbackFailureCode,
      playbackRate,
      removeDownload,
      resumeLoadedEpisode,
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
        <PodcastBackgroundTaskSideEffects />
        <PodcastPlaybackSideEffects
          currentEpisode={currentEpisode}
          currentFeed={currentFeed}
          currentPlaybackQueue={currentPlaybackQueue}
          currentPlaybackQueueIndex={currentPlaybackQueueIndex}
          currentPlaybackContext={currentPlaybackContext}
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
