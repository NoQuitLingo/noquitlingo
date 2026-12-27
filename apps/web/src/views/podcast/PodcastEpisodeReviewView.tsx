import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useNavigate, useParams } from "react-router-dom";
import {
  mediaActivity,
  reviewActivity,
  type ActivityResourceRef,
} from "@noquitlingo/shared/current-activity";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { BackArrowIcon } from "../../components/ui/DirectionalIcons";
import { CheckCircle2, Loader2, RotateCcw, Volume2 } from "lucide-react";

import { authFetch } from "../../api/auth";
import {
  contentReviewApi,
  isLearningSessionId,
  type LearningVersion,
} from "@noquitlingo/api";
import { playerCoreResource } from "@noquitlingo/shared/client-cache";
import {
  getLocalDataRuntime,
  learningSubjectResource,
} from "@noquitlingo/shared/local-data";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { usePodcastSubtitleUpdates } from "@noquitlingo/shared";
import { useWebClientReadModel } from "../../hooks/useWebClientReadModel";
import { usePodcastPlaybackSource } from "../player/usePodcastPlaybackSource";
import { ConfirmDialog } from "../../components/ui";
import { useToast } from "../../components/ui/Toast";
import type {
  ContentBlock,
  ContentBundle,
} from "../../components/content/types";
import { getAutoplaySignalKey } from "./podcastReviewAutoplay";
import {
  getPodcastReviewTranscriptWindow,
  getPodcastReviewEpisodeId,
  getPodcastReviewLoopWindow,
  shouldShowPodcastReviewContext,
} from "./podcastReviewPlayback";
import { bindPodcastReviewLoop } from "./podcastReviewLoop";
import { useGlobalState } from "../../context/GlobalContext";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

interface PodcastReviewItem {
  learning_version?: LearningVersion;
  id: number;
  title: string;
  subtitle?: string | null;
  content_scope_id?: string;
  metadata?: Record<string, unknown>;
}

interface PodcastReviewSignal {
  id: number;
  signal_key?: string;
  sentence_text: string;
  sentence_index: number;
  review_fail_count: number;
  start_time_seconds?: number | null;
  end_time_seconds?: number | null;
}

interface PodcastReviewProgressState {
  review_type: "podcast_episode";
  active_signal_key?: string | null;
  completed_signal_keys?: string[];
  session_fail_counts?: Record<string, number>;
  revealed_signal_keys?: string[];
  context_visible_signal_keys?: string[];
  review_complete?: boolean;
}

interface PodcastReviewResumeState {
  currentIndex: number;
  completedSignalKeys: string[];
  sessionFailCounts: Record<string, number>;
  revealedSignalKeys: string[];
  contextVisibleSignalKeys: string[];
  reviewComplete: boolean;
}

interface PodcastEpisodeReviewViewProps {
  item?: PodcastReviewItem;
  signals?: PodcastReviewSignal[];
  currentIndex?: number;
}

const getSignalKey = (signal: PodcastReviewSignal) =>
  signal.signal_key || `signal:${signal.id}`;

const normalizeSignalKeys = (values: Iterable<unknown> | null | undefined) =>
  Array.from(
    new Set(
      Array.from(values || [])
        .map((value) => String(value || "").trim())
        .filter(Boolean),
    ),
  );

const normalizeSessionFailCounts = (
  value: Record<string, number> | null | undefined,
) => {
  const normalized: Record<string, number> = {};
  for (const [key, rawCount] of Object.entries(value || {})) {
    const nextKey = String(key || "").trim();
    if (!nextKey) {
      continue;
    }
    const nextCount = Number(rawCount);
    normalized[nextKey] = Number.isFinite(nextCount)
      ? Math.max(Math.trunc(nextCount), 0)
      : 0;
  }
  return normalized;
};

const findFirstIncompleteSignalIndex = (
  signals: PodcastReviewSignal[],
  completedSignalKeys: string[],
) => {
  const completedSet = new Set(completedSignalKeys);
  return signals.findIndex((signal) => !completedSet.has(getSignalKey(signal)));
};

const findNextIncompleteSignalIndex = (
  signals: PodcastReviewSignal[],
  completedSignalKeys: string[],
  currentIndex: number,
) => {
  const completedSet = new Set(completedSignalKeys);
  for (let index = currentIndex + 1; index < signals.length; index += 1) {
    if (!completedSet.has(getSignalKey(signals[index]))) {
      return index;
    }
  }
  for (let index = 0; index < signals.length; index += 1) {
    if (!completedSet.has(getSignalKey(signals[index]))) {
      return index;
    }
  }
  return -1;
};

export function resolvePodcastReviewResumeState({
  signals,
  progressState,
}: {
  signals: PodcastReviewSignal[];
  progressState: PodcastReviewProgressState | null | undefined;
}): PodcastReviewResumeState {
  const completedSignalKeys = normalizeSignalKeys(
    progressState?.completed_signal_keys,
  );
  const revealedSignalKeys = normalizeSignalKeys(
    progressState?.revealed_signal_keys,
  );
  const contextVisibleSignalKeys = normalizeSignalKeys(
    progressState?.context_visible_signal_keys,
  );
  const sessionFailCounts = normalizeSessionFailCounts(
    progressState?.session_fail_counts,
  );
  const activeSignalKey =
    typeof progressState?.active_signal_key === "string"
      ? progressState.active_signal_key.trim() || null
      : null;
  const firstIncompleteIndex = findFirstIncompleteSignalIndex(
    signals,
    completedSignalKeys,
  );
  const activeIndex = activeSignalKey
    ? signals.findIndex((signal) => getSignalKey(signal) === activeSignalKey)
    : -1;

  let currentIndex = 0;
  let reviewComplete = Boolean(progressState?.review_complete);

  if (activeIndex >= 0) {
    currentIndex = activeIndex;
  } else if (firstIncompleteIndex >= 0) {
    currentIndex = firstIncompleteIndex;
  }

  if (reviewComplete && firstIncompleteIndex >= 0) {
    reviewComplete = false;
    currentIndex = firstIncompleteIndex;
  }

  return {
    currentIndex,
    completedSignalKeys,
    sessionFailCounts,
    revealedSignalKeys,
    contextVisibleSignalKeys,
    reviewComplete,
  };
}

export function buildPodcastReviewProgressState({
  signals,
  currentIndex,
  completedSignalKeys,
  sessionFailCounts,
  revealedKeys,
  contextVisibleKeys,
  reviewComplete,
}: {
  signals: PodcastReviewSignal[];
  currentIndex: number;
  completedSignalKeys: string[];
  sessionFailCounts: Record<string, number>;
  revealedKeys: Set<string>;
  contextVisibleKeys: Set<string>;
  reviewComplete: boolean;
}): PodcastReviewProgressState {
  const activeSignal = signals[currentIndex] || null;
  return {
    review_type: "podcast_episode",
    active_signal_key:
      !reviewComplete && activeSignal ? getSignalKey(activeSignal) : null,
    completed_signal_keys: normalizeSignalKeys(completedSignalKeys),
    session_fail_counts: normalizeSessionFailCounts(sessionFailCounts),
    revealed_signal_keys: normalizeSignalKeys(revealedKeys),
    context_visible_signal_keys: normalizeSignalKeys(contextVisibleKeys),
    review_complete: reviewComplete,
  };
}

const getTranscriptSentences = (bundle: ContentBundle | null): string[] => {
  if (!bundle?.blocks) return [];
  return bundle.blocks
    .filter((block: ContentBlock) => block.type === "audio_segment")
    .map((block: ContentBlock) => block.sentences?.[0] || block.text || "");
};

const playAdvanceCue = async () => {
  const AudioCtxCtor =
    (
      window as unknown as {
        AudioContext?: typeof AudioContext;
        webkitAudioContext?: typeof AudioContext;
      }
    ).AudioContext ??
    (
      window as unknown as {
        AudioContext?: typeof AudioContext;
        webkitAudioContext?: typeof AudioContext;
      }
    ).webkitAudioContext;

  if (!AudioCtxCtor) {
    return;
  }

  const ctx = new AudioCtxCtor();
  const now = ctx.currentTime;
  const oscillator = ctx.createOscillator();
  const gain = ctx.createGain();
  oscillator.type = "triangle";
  oscillator.frequency.setValueAtTime(880, now);
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.exponentialRampToValueAtTime(0.14, now + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
  oscillator.connect(gain);
  gain.connect(ctx.destination);
  oscillator.start(now);
  oscillator.stop(now + 0.16);
  window.setTimeout(() => void ctx.close(), 220);
};

export default function PodcastEpisodeReviewView(
  props: PodcastEpisodeReviewViewProps,
) {
  const cache = getWebClientCache();
  const subscribe = useCallback(
    (listener: () => void) => cache.subscribe(listener),
    [cache],
  );
  const scope = useSyncExternalStore(
    subscribe,
    () => cache.getScope(),
    () => null,
  );
  // Review sessions/ratings are never restored from a content cache, nor may a
  // mounted session survive changing the active backend/account.
  return <PodcastEpisodeReviewContent key={scope} {...props} />;
}

function PodcastEpisodeReviewContent({
  item: previewItem,
  signals: previewSignals,
  currentIndex: previewCurrentIndex = 0,
}: PodcastEpisodeReviewViewProps) {
  const { itemId } = useParams();
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { formatMessage, formatter, t, locale } = useI18n();
  const {
    state: { settings },
  } = useGlobalState();
  const [item, setItem] = useState<PodcastReviewItem | null>(
    previewItem || null,
  );
  const [signals, setSignals] = useState<PodcastReviewSignal[]>(
    previewSignals || [],
  );
  const [loading, setLoading] = useState(!previewItem || !previewSignals);
  const [itemLoadFailure, setItemLoadFailure] =
    useState<MessageDescriptor | null>(null);
  const [itemLoadRetryKey, setItemLoadRetryKey] = useState(0);
  const [sessionFailure, setSessionFailure] =
    useState<MessageDescriptor | null>(null);
  const [sessionRetryKey, setSessionRetryKey] = useState(0);
  const [audioFailure, setAudioFailure] = useState<MessageDescriptor | null>(
    null,
  );
  const [audioRetryKey, setAudioRetryKey] = useState(0);
  const [sessionId, setSessionId] = useState<number | string | null>(null);
  const [currentIndex, setCurrentIndex] = useState(previewCurrentIndex);
  const [completedSignalKeys, setCompletedSignalKeys] = useState<string[]>([]);
  const [reviewComplete, setReviewComplete] = useState(false);
  const [progressReady, setProgressReady] = useState(
    Boolean(previewItem && previewSignals),
  );
  const [submitting, setSubmitting] = useState(false);
  const [isAbandonConfirmOpen, setIsAbandonConfirmOpen] = useState(false);
  const [sessionFailCounts, setSessionFailCounts] = useState<
    Record<string, number>
  >({});
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(new Set());
  const [contextVisibleKeys, setContextVisibleKeys] = useState<Set<string>>(
    new Set(),
  );
  const [lastAutoplayKey, setLastAutoplayKey] = useState<string | null>(null);
  const [audioReady, setAudioReady] = useState(false);
  const [audioElement, setAudioElement] = useState<HTMLAudioElement | null>(
    null,
  );
  const [playbackContext, setPlaybackContext] = useState({
    isPlaying: false,
    positionSec: 0,
    durationSec: 0,
    playbackRate: 1,
  });
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const segmentStartAtRef = useRef<number | null>(null);
  const segmentStopAtRef = useRef<number | null>(null);
  const reviewContextSequenceRef = useRef(0);
  const terminalReviewSessionRef = useRef<string | null>(null);

  const setAudioNode = useCallback((node: HTMLAudioElement | null) => {
    audioRef.current = node;
    setAudioElement(node);
  }, []);

  const updatePlaybackContext = useCallback(
    (audio: HTMLAudioElement | null) => {
      if (!audio) return;
      setPlaybackContext({
        isPlaying: !audio.paused,
        positionSec: Math.floor(Math.max(0, audio.currentTime || 0)),
        durationSec: Math.floor(
          Math.max(0, Number.isFinite(audio.duration) ? audio.duration : 0),
        ),
        playbackRate: audio.playbackRate || 1,
      });
    },
    [],
  );

  const effectiveItem = previewItem || item;
  const effectiveSignals = previewSignals || signals;
  const contextReviewSessionId =
    sessionId != null
      ? String(sessionId)
      : previewItem && effectiveItem
        ? `preview-${effectiveItem.id}`
        : null;
  const activeSignal = effectiveSignals[currentIndex] || null;
  const activeSignalKey = activeSignal ? getSignalKey(activeSignal) : null;
  const progressState = useMemo(
    () =>
      buildPodcastReviewProgressState({
        signals: effectiveSignals,
        currentIndex,
        completedSignalKeys,
        sessionFailCounts,
        revealedKeys,
        contextVisibleKeys,
        reviewComplete,
      }),
    [
      completedSignalKeys,
      contextVisibleKeys,
      currentIndex,
      effectiveSignals,
      revealedKeys,
      reviewComplete,
      sessionFailCounts,
    ],
  );

  const episodeId = useMemo(
    () => getPodcastReviewEpisodeId(effectiveItem),
    [effectiveItem],
  );
  const core = useWebClientReadModel(
    playerCoreResource(authFetch, {
      sourceType: "podcast",
      contentId: String(episodeId ?? 1),
      locale,
    }),
    episodeId != null && !previewItem,
  );
  const bundle = core.data.value as ContentBundle | undefined;
  const playback = usePodcastPlaybackSource({
    episodeId: previewItem ? undefined : (episodeId ?? undefined),
    proxyPlaybackEnabled: settings.podcastProxyPlaybackEnabled,
    reloadVersion: audioRetryKey,
  });
  const audioUrl = playback.result?.audioUrl ?? "";
  const updates = usePodcastSubtitleUpdates({
    cache: getWebClientCache(),
    request: authFetch,
    episodeId,
    currentRevision: bundle
      ? String(bundle.metadata?.transcript_revision ?? "unknown")
      : core.data.error
        ? "missing"
        : undefined,
    refreshCore: core.actions.refresh,
    isCoreRefreshing: core.data.isRefreshing,
    enabled: episodeId != null && !previewItem,
    queryClient: getWebClientReadQueryClient(),
  });
  const { retry: retryStatus } = updates.actions;
  const contentFailure =
    !previewItem &&
    episodeId != null &&
    (core.data.error ||
      core.data.cacheResult?.refreshFailed ||
      updates.data.error)
      ? describeMessage(
          bundle
            ? "player:errors.refreshContentMessage"
            : "player:errors.transcriptLoadMessage",
        )
      : null;
  const visibleAudioFailure =
    audioFailure ??
    (playback.error
      ? describeMessage("podcast:review.audio.loadMessage")
      : null);
  const { refresh: refreshCore } = core.actions;
  const reviewResource = useMemo<ActivityResourceRef | null>(() => {
    if (!effectiveItem) return null;
    return {
      type: "review_set",
      id: String(itemId || effectiveItem.id),
      title: effectiveItem.title,
    };
  }, [effectiveItem, itemId]);

  const transcriptSentences = useMemo(
    () => getTranscriptSentences(bundle ?? null),
    [bundle],
  );
  const highDifficultyCount = useMemo(
    () =>
      effectiveSignals.filter(
        (signal) => (sessionFailCounts[getSignalKey(signal)] || 0) >= 2,
      ).length,
    [effectiveSignals, sessionFailCounts],
  );

  const currentContext = useMemo(() => {
    if (!activeSignal) {
      return { previous: null, current: null, next: null };
    }
    const idx = activeSignal.sentence_index;
    return {
      previous: transcriptSentences[idx - 1] || null,
      current: transcriptSentences[idx] || activeSignal.sentence_text,
      next: transcriptSentences[idx + 1] || null,
    };
  }, [activeSignal, transcriptSentences]);

  useEffect(() => {
    if (!audioElement) {
      return;
    }

    return bindPodcastReviewLoop(
      audioElement,
      segmentStartAtRef,
      segmentStopAtRef,
    );
  }, [audioElement]);

  useEffect(() => {
    if (previewItem && previewSignals) {
      return;
    }

    if (!itemId) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setItemLoadFailure(null);

    const loadItem = async () => {
      const runtime = getLocalDataRuntime();
      if (itemLoadRetryKey > 0 && runtime) {
        // Manual retry must bypass the failed preparation's backoff. Remounting
        // the read alone only reopens the missing local subject until it is due.
        await runtime.synchronize(
          learningSubjectResource("podcast", itemId),
          true,
        );
      }
      if (cancelled) return null;
      return Promise.all([
        contentReviewApi.getItem<PodcastReviewItem>(itemId),
        contentReviewApi.getSignals<PodcastReviewSignal>(itemId),
      ]);
    };
    void loadItem()
      .then((result) => {
        if (cancelled || !result) return;
        const [nextItem, nextSignals] = result;
        setItem(nextItem);
        setSignals(nextSignals || []);
      })
      .catch((error) => {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage("podcast:review.unavailableTitle"),
            messageDescriptor: describeMessage(
              "podcast:review.unavailableMessage",
            ),
          },
          { operation: "podcast_review.item.load" },
        );
        if (!cancelled) {
          setItemLoadFailure(feedback.messageDescriptor);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [itemId, itemLoadRetryKey, previewItem, previewSignals]);

  useEffect(() => {
    const audio = audioRef.current;
    if (!audioUrl || !audio) {
      setAudioReady(false);
      return;
    }

    const markReady = () => {
      setAudioFailure(null);
      setAudioReady(true);
    };
    const markNotReady = () => {
      setAudioReady(false);
    };
    const markUnavailable = () => {
      reportWebActionFailure(
        { code: "podcast_review_media_error" },
        { operation: "podcast_review.audio.load" },
      );
      setAudioReady(false);
      setAudioFailure(describeMessage("podcast:review.audio.playMessage"));
    };

    setAudioReady(audio.readyState >= HTMLMediaElement.HAVE_METADATA);
    audio.addEventListener("loadedmetadata", markReady);
    audio.addEventListener("canplay", markReady);
    audio.addEventListener("emptied", markNotReady);
    audio.addEventListener("error", markUnavailable);

    return () => {
      audio.removeEventListener("loadedmetadata", markReady);
      audio.removeEventListener("canplay", markReady);
      audio.removeEventListener("emptied", markNotReady);
      audio.removeEventListener("error", markUnavailable);
    };
  }, [audioUrl]);

  useEffect(() => {
    if (
      previewItem ||
      !effectiveItem ||
      sessionId != null ||
      !itemId ||
      loading ||
      effectiveSignals.length === 0
    ) {
      return;
    }

    let cancelled = false;
    setProgressReady(false);
    setSessionFailure(null);
    void contentReviewApi
      .startSession<PodcastReviewProgressState>(itemId, item?.learning_version)
      .then((response) => {
        if (cancelled) return;
        const sessionResponse = response as {
          review_session_id?: number | string;
          progress_state?: PodcastReviewProgressState | null;
        };
        const nextSessionId = sessionResponse.review_session_id;
        if (!isLearningSessionId(nextSessionId)) {
          throw new Error("Missing review_session_id");
        }
        const resumeState = resolvePodcastReviewResumeState({
          signals: effectiveSignals,
          progressState: sessionResponse.progress_state,
        });
        reviewContextSequenceRef.current = 0;
        terminalReviewSessionRef.current = null;
        reviewActivity.sessionStarted({
          sourceId: "web:podcast-review",
          reviewSessionId: String(nextSessionId),
          reviewMode: "podcast",
          sequence: ++reviewContextSequenceRef.current,
          initialItemCount: effectiveSignals.length,
        });
        setSessionId(nextSessionId);
        setCurrentIndex(resumeState.currentIndex);
        setCompletedSignalKeys(resumeState.completedSignalKeys);
        setSessionFailCounts(resumeState.sessionFailCounts);
        setRevealedKeys(new Set(resumeState.revealedSignalKeys));
        setContextVisibleKeys(new Set(resumeState.contextVisibleSignalKeys));
        setReviewComplete(resumeState.reviewComplete);
        setLastAutoplayKey(null);
        setProgressReady(true);
      })
      .catch((error) => {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage("podcast:review.notStartedTitle"),
            messageDescriptor: describeMessage(
              "podcast:review.notStartedMessage",
            ),
          },
          { operation: "podcast_review.session.start" },
        );
        if (!cancelled) {
          setSessionFailure(feedback.messageDescriptor);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    effectiveItem,
    effectiveSignals,
    itemId,
    item?.learning_version,
    loading,
    previewItem,
    sessionId,
    sessionRetryKey,
  ]);

  useEffect(() => {
    if (
      previewItem ||
      sessionId == null ||
      !itemId ||
      loading ||
      !progressReady ||
      effectiveSignals.length === 0
    ) {
      return;
    }

    const timer = window.setTimeout(() => {
      void contentReviewApi
        .saveSessionProgress(itemId, sessionId, {
          progress_state: progressState,
        })
        .catch((error) => {
          reportWebActionFailure(error, {
            operation: "podcast_review.progress.save",
            severity: "warning",
          });
        });
    }, 350);

    return () => {
      window.clearTimeout(timer);
    };
  }, [
    effectiveSignals.length,
    itemId,
    loading,
    previewItem,
    progressReady,
    progressState,
    sessionId,
  ]);

  const playSignal = useCallback(
    async (signal: PodcastReviewSignal | null, playbackRate = 1) => {
      const audio = audioRef.current;
      const loopWindow = getPodcastReviewLoopWindow(
        signal,
        undefined,
        audio?.duration,
      );
      if (!audio || !loopWindow) {
        return false;
      }

      segmentStartAtRef.current = loopWindow.startTime;
      segmentStopAtRef.current = loopWindow.stopTime;
      audio.playbackRate = playbackRate;
      audio.currentTime = loopWindow.startTime;
      try {
        await audio.play();
        setAudioFailure(null);
        return true;
      } catch (error) {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:review.audio.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              error instanceof Error && error.name === "NotAllowedError"
                ? "podcast:review.audio.permissionMessage"
                : "podcast:review.audio.playMessage",
            ),
          },
          { operation: "podcast_review.audio.play" },
        );
        setAudioFailure(feedback.messageDescriptor);
        return false;
      }
    },
    [],
  );

  const emitReviewAnswer = useCallback(
    (action: "got_it" | "still_unclear", kind: "answer" | "correction") => {
      if (
        !activeSignal ||
        !effectiveItem ||
        !reviewResource ||
        !contextReviewSessionId
      ) {
        return;
      }
      reviewActivity.responseRecorded({
        sourceId: "web:podcast-review",
        resource: reviewResource,
        reviewItemId: `${effectiveItem.id}:${activeSignal.sentence_index}`,
        action,
        kind,
        reviewMode: "podcast",
        trigger: "explicit",
        outcomeAuthority: "session_state",
        reviewSessionId: contextReviewSessionId,
        sequence: ++reviewContextSequenceRef.current,
        sentence: activeSignal.sentence_text,
      });
    },
    [activeSignal, contextReviewSessionId, effectiveItem, reviewResource],
  );

  const handleReplay = useCallback(
    (playbackRate: number, triggerDetail: string) => {
      void (async () => {
        const played = await playSignal(activeSignal, playbackRate);
        if (!played || !activeSignal || !reviewResource) return;
        mediaActivity.segmentReplayed({
          sourceId: "web:podcast-review",
          resource: reviewResource,
          segmentIndex: activeSignal.sentence_index,
          startSec: activeSignal.start_time_seconds ?? undefined,
          endSec: activeSignal.end_time_seconds ?? undefined,
          trigger: "button",
          triggerDetail,
        });
      })();
    },
    [activeSignal, playSignal, reviewResource],
  );

  const handleRevealCurrentSentence = useCallback(() => {
    if (
      !activeSignal ||
      !effectiveItem ||
      !reviewResource ||
      !contextReviewSessionId
    ) {
      return;
    }
    const key = getSignalKey(activeSignal);
    if (revealedKeys.has(key)) return;

    setRevealedKeys((prev) => new Set(prev).add(key));
    reviewActivity.contextRevealed({
      sourceId: "web:podcast-review",
      resource: reviewResource,
      reviewItemId: `${effectiveItem.id}:${activeSignal.sentence_index}`,
      reviewMode: "podcast",
      reviewSessionId: contextReviewSessionId,
      sequence: ++reviewContextSequenceRef.current,
      trigger: "sentence_reveal",
      sentence: activeSignal.sentence_text,
    });
  }, [
    activeSignal,
    contextReviewSessionId,
    effectiveItem,
    revealedKeys,
    reviewResource,
  ]);

  useEffect(() => {
    const nextAutoplayKey = getAutoplaySignalKey({
      audioReady,
      reviewComplete,
      activeSignalKey,
      lastAutoplayKey,
    });

    if (!nextAutoplayKey || !activeSignal) {
      return;
    }

    setLastAutoplayKey(nextAutoplayKey);
    void playSignal(activeSignal, 1);
  }, [
    activeSignal,
    activeSignalKey,
    audioReady,
    lastAutoplayKey,
    playSignal,
    reviewComplete,
  ]);

  const handleStillUnclear = useCallback(() => {
    if (!activeSignal || !contextReviewSessionId) return;
    const key = getSignalKey(activeSignal);
    if (
      !contextVisibleKeys.has(key) &&
      effectiveItem &&
      reviewResource &&
      contextReviewSessionId
    ) {
      reviewActivity.contextRevealed({
        sourceId: "web:podcast-review",
        resource: reviewResource,
        reviewItemId: `${effectiveItem.id}:${activeSignal.sentence_index}`,
        reviewMode: "podcast",
        reviewSessionId: contextReviewSessionId,
        sequence: ++reviewContextSequenceRef.current,
        trigger: "still_unclear",
        sentence: activeSignal.sentence_text,
      });
    }
    setSessionFailCounts((prev) => ({
      ...prev,
      [key]: (prev[key] || 0) + 1,
    }));
    setRevealedKeys((prev) => new Set(prev).add(key));
    setContextVisibleKeys((prev) => new Set(prev).add(key));
    emitReviewAnswer(
      "still_unclear",
      (sessionFailCounts[key] || 0) > 0 ? "correction" : "answer",
    );
    handleReplay(1, "still_unclear");
  }, [
    activeSignal,
    contextVisibleKeys,
    effectiveItem,
    emitReviewAnswer,
    handleReplay,
    reviewResource,
    contextReviewSessionId,
    sessionFailCounts,
  ]);

  const handleNext = useCallback(async () => {
    if (!activeSignal || !contextReviewSessionId) {
      return;
    }

    const nextCompletedSignalKeys = normalizeSignalKeys([
      ...completedSignalKeys,
      getSignalKey(activeSignal),
    ]);
    const nextIndex = findNextIncompleteSignalIndex(
      effectiveSignals,
      nextCompletedSignalKeys,
      currentIndex,
    );

    audioRef.current?.pause();
    segmentStartAtRef.current = null;
    segmentStopAtRef.current = null;
    await playAdvanceCue();
    emitReviewAnswer(
      "got_it",
      (sessionFailCounts[getSignalKey(activeSignal)] || 0) > 0
        ? "correction"
        : "answer",
    );
    if (effectiveItem && reviewResource && contextReviewSessionId) {
      const nextSignal =
        nextIndex >= 0 ? effectiveSignals[nextIndex] : undefined;
      reviewActivity.itemAdvanced({
        sourceId: "web:podcast-review",
        resource: reviewResource,
        reviewItemId: `${effectiveItem.id}:${activeSignal.sentence_index}`,
        toItemId: nextSignal
          ? `${effectiveItem.id}:${nextSignal.sentence_index}`
          : undefined,
        reviewMode: "podcast",
        reviewSessionId: contextReviewSessionId,
        sequence: ++reviewContextSequenceRef.current,
        reason: "got_it_next",
        queueCompleted: nextIndex < 0,
        sentence: activeSignal.sentence_text,
      });
    }
    setCompletedSignalKeys(nextCompletedSignalKeys);
    if (nextIndex < 0) {
      setReviewComplete(true);
      return;
    }
    setReviewComplete(false);
    setCurrentIndex(nextIndex);
  }, [
    activeSignal,
    completedSignalKeys,
    currentIndex,
    effectiveSignals,
    effectiveItem,
    emitReviewAnswer,
    reviewResource,
    contextReviewSessionId,
    sessionFailCounts,
  ]);

  const handleCompleteReview = useCallback(async () => {
    if (!itemId || sessionId == null || previewItem) {
      return;
    }

    setSubmitting(true);
    try {
      await contentReviewApi.completeItem(itemId, {
        review_session_id: sessionId,
        signal_count: highDifficultyCount,
        signals: effectiveSignals.flatMap((signal) => {
          const failCount = sessionFailCounts[getSignalKey(signal)] || 0;
          if (failCount <= 0) {
            return [];
          }
          return [
            {
              signal_type: "podcast_unclear_sentence",
              signal_key: getSignalKey(signal),
              sentence_index: signal.sentence_index,
              sentence_text: signal.sentence_text,
              review_fail_count: failCount,
              mark_count: 0,
              start_time_seconds: signal.start_time_seconds,
              end_time_seconds: signal.end_time_seconds,
              metadata: {},
            },
          ];
        }),
        result_summary: {
          high_difficulty_count: highDifficultyCount,
          reviewed_sentence_count: effectiveSignals.length,
        },
      });
      terminalReviewSessionRef.current = String(sessionId);
      reviewActivity.sessionCompleted({
        sourceId: "web:podcast-review",
        reviewSessionId: String(sessionId),
        reviewMode: "podcast",
        sequence: ++reviewContextSequenceRef.current,
        reviewedItemCount: effectiveSignals.length,
      });
      addToast(t("podcast:review.scheduled"), "success");
      navigate("/review?tab=podcast");
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          titleDescriptor: describeMessage("podcast:review.notCompletedTitle"),
          messageDescriptor: describeMessage(
            "podcast:review.notCompletedWebMessage",
          ),
        },
        { operation: "podcast_review.session.complete" },
      );
      addToast(formatMessage(feedback.messageDescriptor), "error");
    } finally {
      setSubmitting(false);
    }
  }, [
    addToast,
    formatMessage,
    t,
    effectiveSignals,
    highDifficultyCount,
    itemId,
    navigate,
    previewItem,
    sessionFailCounts,
    sessionId,
  ]);

  const handleAbandonReview = useCallback(async () => {
    if (!itemId || sessionId == null || previewItem) {
      return;
    }

    setSubmitting(true);
    try {
      await contentReviewApi.abandonItem(itemId, {
        review_session_id: sessionId,
        result_summary: {
          high_difficulty_count: highDifficultyCount,
          reviewed_sentence_count: effectiveSignals.length,
          reason: "manual_abandon",
        },
      });
      terminalReviewSessionRef.current = String(sessionId);
      reviewActivity.sessionExited({
        sourceId: "web:podcast-review",
        reviewSessionId: String(sessionId),
        reviewMode: "podcast",
        sequence: ++reviewContextSequenceRef.current,
        reviewedItemCount: completedSignalKeys.length,
        reason: "abandoned",
      });
      addToast(t("podcast:review.resetNotice"), "warning");
      navigate("/review?tab=podcast");
    } catch (error) {
      const feedback = resolveWebActionFailure(
        error,
        {
          titleDescriptor: describeMessage("podcast:review.notResetTitle"),
          messageDescriptor: describeMessage("podcast:review.notResetMessage"),
        },
        { operation: "podcast_review.session.abandon" },
      );
      addToast(formatMessage(feedback.messageDescriptor), "error");
    } finally {
      setSubmitting(false);
    }
  }, [
    addToast,
    formatMessage,
    t,
    completedSignalKeys.length,
    effectiveSignals.length,
    highDifficultyCount,
    itemId,
    navigate,
    previewItem,
    sessionId,
  ]);

  const handleRetryAudio = useCallback(() => {
    if (audioFailure || playback.error) {
      audioRef.current?.pause();
      setAudioReady(false);
      setAudioFailure(null);
      setAudioRetryKey((value) => value + 1);
    }
  }, [audioFailure, playback.error]);
  const handleRetryContent = useCallback(() => {
    void refreshCore();
    void retryStatus();
  }, [refreshCore, retryStatus]);

  const handleBackToPodcastReview = useCallback(() => {
    const currentSessionId = sessionId == null ? null : String(sessionId);
    if (
      currentSessionId &&
      terminalReviewSessionRef.current !== currentSessionId
    ) {
      terminalReviewSessionRef.current = currentSessionId;
      reviewActivity.sessionExited({
        sourceId: "web:podcast-review",
        reviewSessionId: currentSessionId,
        reviewMode: "podcast",
        sequence: ++reviewContextSequenceRef.current,
        reviewedItemCount: completedSignalKeys.length,
        reason: "route_exit",
      });
    }
    navigate("/review?tab=podcast");
  }, [completedSignalKeys.length, navigate, sessionId]);

  const activeSentenceText =
    currentContext.current || activeSignal?.sentence_text || "";
  const isActiveSentenceRevealed =
    activeSignal != null && revealedKeys.has(getSignalKey(activeSignal));
  const isContextVisible = shouldShowPodcastReviewContext(
    activeSignalKey,
    revealedKeys,
    contextVisibleKeys,
  );
  const transcriptWindowLines = getPodcastReviewTranscriptWindow({
    previous: currentContext.previous,
    current: currentContext.current,
    next: currentContext.next,
    fallbackCurrent: activeSentenceText,
    isContextVisible,
  });

  useDetailedActivitySource({
    ownerId: "web:podcast-review",
    domain: "review",
    activity: "reviewing_podcast",
    title: effectiveItem?.title || t("podcast:review.title"),
    resource: reviewResource || undefined,
    data: {
      loading,
      available: Boolean(effectiveItem && effectiveSignals.length > 0),
      reviewComplete,
      submitting,
      progress: {
        current: effectiveSignals.length > 0 ? currentIndex + 1 : 0,
        total: effectiveSignals.length,
        completed: completedSignalKeys.length,
        highDifficulty: highDifficultyCount,
      },
      playback: {
        ready: audioReady,
        episodeId: episodeId ?? undefined,
        ...playbackContext,
      },
      activeSignal: activeSignal
        ? {
            id: getSignalKey(activeSignal),
            sentenceIndex: activeSignal.sentence_index,
            sentence: activeSignal.sentence_text,
            startSec: activeSignal.start_time_seconds,
            endSec: activeSignal.end_time_seconds,
            revealed: isActiveSentenceRevealed,
            contextVisible: isContextVisible,
            sessionFailCount:
              sessionFailCounts[getSignalKey(activeSignal)] || 0,
          }
        : undefined,
      transcriptWindow: isContextVisible ? currentContext : undefined,
    },
  });

  if (loading) {
    return (
      <div
        role="status"
        aria-label={t("podcast:review.loading")}
        className="flex min-h-screen items-center justify-center gap-3 bg-surface-canvas text-text-primary"
      >
        <Loader2
          aria-hidden="true"
          className="h-8 w-8 animate-spin text-action-primary-bg"
        />
        <span className="text-sm text-text-secondary">
          {t("podcast:review.loading")}
        </span>
      </div>
    );
  }

  if (itemLoadFailure) {
    return (
      <main className="min-h-screen bg-surface-canvas px-4 py-10 text-text-primary">
        <section
          role="alert"
          className="mx-auto max-w-3xl rounded-3xl border border-border bg-surface-card p-6"
        >
          <h1 className="text-2xl font-semibold">
            {t("podcast:review.unavailableTitle")}
          </h1>
          <p className="mt-2 text-sm text-text-secondary">
            {formatMessage(itemLoadFailure)}
          </p>
          <div className="mt-5 flex flex-wrap gap-3">
            <button
              type="button"
              onClick={() => setItemLoadRetryKey((value) => value + 1)}
              className="rounded-xl bg-action-primary-bg px-4 py-2.5 text-sm font-semibold text-text-inverse"
            >
              {t("podcast:actions.tryAgain")}
            </button>
            <button
              type="button"
              onClick={() => navigate("/review?tab=podcast")}
              className="rounded-xl border border-border px-4 py-2.5 text-sm font-semibold text-text-secondary"
            >
              {t("podcast:review.back")}
            </button>
          </div>
        </section>
      </main>
    );
  }

  if (!effectiveItem || effectiveSignals.length === 0) {
    return (
      <div className="min-h-screen bg-surface-canvas px-4 py-10 text-text-primary">
        <div className="mx-auto max-w-3xl rounded-3xl border border-border bg-surface-card p-6">
          <button
            type="button"
            onClick={() => navigate("/review?tab=podcast")}
            className="inline-flex items-center gap-2 text-xs uppercase tracking-[0.2em] text-text-muted"
          >
            <BackArrowIcon className="h-4 w-4" />
            {t("podcast:review.back")}
          </button>
          <h1 className="mt-4 text-2xl font-semibold">
            {t("podcast:review.unavailableTitle")}
          </h1>
          <p className="mt-2 text-sm text-text-secondary">
            {t(
              effectiveItem
                ? "podcast:review.noReviewableSentences"
                : "podcast:review.chooseAnother",
            )}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas text-text-primary flex flex-col">
      <audio
        ref={setAudioNode}
        src={audioUrl || undefined}
        preload="auto"
        onLoadedMetadata={(event) => updatePlaybackContext(event.currentTarget)}
        onPlay={(event) => updatePlaybackContext(event.currentTarget)}
        onPause={(event) => updatePlaybackContext(event.currentTarget)}
        onRateChange={(event) => updatePlaybackContext(event.currentTarget)}
        onTimeUpdate={(event) => updatePlaybackContext(event.currentTarget)}
        className="hidden"
      />

      <header className="shrink-0 border-b border-border bg-surface-canvas/90 backdrop-blur-xl">
        <div className="mx-auto flex max-w-4xl items-center gap-3 px-4 py-4">
          <button
            type="button"
            onClick={handleBackToPodcastReview}
            className="inline-flex items-center gap-1.5 rounded-lg border border-border bg-surface-card/95 px-2.5 py-1.5 text-[10px] font-bold uppercase tracking-wider text-text-secondary transition hover:bg-surface-raisedHover hover:text-text-primary"
          >
            <BackArrowIcon className="h-3.5 w-3.5" />
            <span>{t("podcast:review.backShort")}</span>
          </button>
          <div className="min-w-0 flex-1">
            <h1 className="truncate text-xl font-semibold">
              {effectiveItem.title}
            </h1>
            {effectiveItem.subtitle && (
              <p className="text-sm text-text-secondary">
                {effectiveItem.subtitle}
              </p>
            )}
          </div>
        </div>
      </header>

      {sessionFailure ? (
        <section
          role="alert"
          className="mx-auto mt-4 w-[calc(100%-2rem)] max-w-4xl rounded-2xl border border-status-error-fg/35 bg-status-error-fg/10 px-4 py-3 text-sm text-status-error-fg"
        >
          <p>{formatMessage(sessionFailure)}</p>
          <button
            type="button"
            onClick={() => setSessionRetryKey((value) => value + 1)}
            className="mt-2 rounded-lg border border-status-error-fg/40 px-3 py-2 font-semibold hover:bg-status-error-fg/10"
          >
            {t("podcast:actions.tryAgain")}
          </button>
        </section>
      ) : null}

      {contentFailure ? (
        <section
          role="status"
          className="mx-auto mt-4 w-[calc(100%-2rem)] max-w-4xl rounded-2xl border border-border-default bg-surface-card px-4 py-3 text-sm text-text-secondary"
        >
          <p>{formatMessage(contentFailure)}</p>
          <button
            type="button"
            onClick={handleRetryContent}
            className="mt-2 font-semibold underline"
          >
            {t("common:actions.retry")}
          </button>
        </section>
      ) : null}

      {visibleAudioFailure ? (
        <section
          role="status"
          className="mx-auto mt-4 w-[calc(100%-2rem)] max-w-4xl rounded-2xl border border-status-warning-fg/35 bg-status-warning-fg/10 px-4 py-3 text-sm text-status-warning-fg"
        >
          <p>{formatMessage(visibleAudioFailure)}</p>
          {episodeId != null ? (
            <button
              type="button"
              onClick={handleRetryAudio}
              className="mt-2 rounded-lg border border-status-warning-fg/40 px-3 py-2 font-semibold hover:bg-status-warning-fg/10"
            >
              {t("podcast:review.audio.tryAgain")}
            </button>
          ) : null}
        </section>
      ) : null}

      <main className="mx-auto w-full max-w-4xl flex-1 min-h-0 overflow-y-auto overscroll-y-contain px-4 py-6 pb-[calc(1.25rem+env(safe-area-inset-bottom,0px))]">
        {reviewComplete ? (
          <section className="rounded-3xl border border-border bg-surface-card p-6 shadow-sm">
            <div className="inline-flex items-center gap-2 text-[11px] uppercase tracking-[0.24em] text-text-muted">
              <CheckCircle2 className="h-3.5 w-3.5 text-action-primary-bg" />
              {t("podcast:review.sessionSummary")}
            </div>
            <h2 className="mt-3 text-2xl font-semibold text-text-primary">
              {t("podcast:review.summaryHeadline")}
            </h2>
            <div className="mt-5 grid gap-3 sm:grid-cols-2">
              <div className="rounded-2xl border border-border bg-surface-canvas/80 p-4">
                <div className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
                  {t("podcast:review.reviewed")}
                </div>
                <div className="mt-2 text-3xl font-semibold">
                  {formatter.formatNumber(effectiveSignals.length)}
                </div>
              </div>
              <div className="rounded-2xl border border-border bg-surface-canvas/80 p-4">
                <div className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
                  {t("podcast:review.highDifficulty")}
                </div>
                <div className="mt-2 text-3xl font-semibold">
                  {formatter.formatNumber(highDifficultyCount)}
                </div>
              </div>
            </div>
            <div className="mt-6 flex flex-col gap-3 sm:flex-row">
              <button
                type="button"
                onClick={() => void handleCompleteReview()}
                disabled={
                  submitting || previewItem !== undefined || sessionId == null
                }
                className="inline-flex items-center justify-center gap-2 rounded-2xl bg-action-primary-bg px-4 py-3 text-xs font-semibold uppercase tracking-[0.18em] text-text-inverse disabled:cursor-not-allowed disabled:opacity-60"
              >
                {submitting ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-4 w-4" />
                )}
                {t("podcast:review.completeReview")}
              </button>
              <button
                type="button"
                onClick={handleBackToPodcastReview}
                className="inline-flex items-center justify-center rounded-2xl border border-border bg-surface-canvas/80 px-4 py-3 text-xs font-semibold uppercase tracking-[0.18em] text-text-secondary"
              >
                {t("podcast:review.returnToReview")}
              </button>
            </div>
          </section>
        ) : (
          <section className="rounded-3xl border border-border bg-surface-card p-6 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
                  {t("podcast:review.progress")}
                </div>
                <div className="mt-2 text-3xl font-semibold text-text-primary">
                  {t("podcast:review.progressPosition", {
                    current: formatter.formatNumber(currentIndex + 1),
                    total: formatter.formatNumber(effectiveSignals.length),
                  })}
                </div>
              </div>
              <button
                type="button"
                onClick={() => setIsAbandonConfirmOpen(true)}
                disabled={
                  submitting || previewItem !== undefined || sessionId == null
                }
                className="inline-flex items-center gap-2 rounded-2xl border border-border bg-surface-canvas/80 px-4 py-3 text-xs font-semibold uppercase tracking-[0.18em] text-text-secondary disabled:cursor-not-allowed disabled:opacity-60"
              >
                <RotateCcw className="h-4 w-4" />
                {t("podcast:review.abandon")}
              </button>
            </div>

            <div className="mt-8">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="text-[11px] uppercase tracking-[0.24em] text-text-muted">
                  {t("podcast:review.currentSentence")}
                </div>
                <div className="text-[11px] uppercase tracking-[0.22em] text-text-muted">
                  {t("podcast:review.autoLoop")}
                </div>
              </div>
              <button
                type="button"
                onClick={handleRevealCurrentSentence}
                disabled={!contextReviewSessionId}
                className="group mt-4 block w-full text-center transition-transform duration-200 disabled:cursor-not-allowed disabled:opacity-60"
              >
                <div className="mx-auto flex min-h-[260px] max-w-5xl flex-col justify-center px-4 py-6 sm:min-h-[320px] sm:px-8 sm:py-10">
                  <div className="flex flex-col items-center justify-center gap-3 sm:gap-5">
                    {transcriptWindowLines.map((line) => {
                      const isOnlyHiddenCurrent =
                        !isContextVisible &&
                        line.isActive &&
                        line.key === "current";

                      return (
                        <div key={line.key} className="w-full">
                          <p
                            className={`leading-[1.18] ${
                              line.isActive
                                ? "mx-auto max-w-4xl text-[clamp(1.3rem,2.8vw,2.2rem)] font-semibold tracking-[-0.02em] text-text-primary"
                                : "mx-auto max-w-4xl text-[clamp(0.82rem,1.45vw,1.05rem)] font-medium tracking-[-0.01em] text-text-muted opacity-35"
                            } ${
                              isOnlyHiddenCurrent && !isActiveSentenceRevealed
                                ? "select-none blur-[10px] opacity-80"
                                : "blur-none"
                            }`}
                            style={
                              line.isActive
                                ? undefined
                                : line.key === "previous"
                                  ? { transform: "translateY(-10px)" }
                                  : { transform: "translateY(10px)" }
                            }
                          >
                            {line.text}
                          </p>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </button>

              {!isContextVisible && (
                <p className="mt-3 text-center text-sm text-text-secondary">
                  {t("podcast:review.focusHint")}
                </p>
              )}
            </div>

            <div className="mt-6 grid grid-cols-2 gap-2 sm:grid-cols-2 sm:gap-3 xl:grid-cols-4">
              <button
                type="button"
                onClick={() => void handleNext()}
                disabled={!contextReviewSessionId}
                className="rounded-2xl bg-action-primary-bg px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-text-inverse disabled:cursor-not-allowed disabled:opacity-60 sm:text-xs sm:tracking-[0.18em]"
              >
                {t("podcast:review.gotItNext")}
              </button>
              <button
                type="button"
                onClick={() => handleReplay(1, "normal_speed")}
                disabled={
                  !audioReady ||
                  activeSignal?.start_time_seconds == null ||
                  activeSignal?.end_time_seconds == null
                }
                className="inline-flex items-center justify-center gap-2 rounded-2xl border border-border bg-surface-canvas/80 px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-text-secondary disabled:cursor-not-allowed disabled:opacity-60 sm:text-xs sm:tracking-[0.18em]"
              >
                <Volume2 className="h-4 w-4" />
                {t("podcast:review.replay")}
              </button>
              <button
                type="button"
                onClick={() => handleReplay(0.8, "slow_speed")}
                disabled={
                  !audioReady ||
                  activeSignal?.start_time_seconds == null ||
                  activeSignal?.end_time_seconds == null
                }
                className="rounded-2xl border border-border bg-surface-canvas/80 px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-text-secondary disabled:cursor-not-allowed disabled:opacity-60 sm:text-xs sm:tracking-[0.18em]"
              >
                {t("podcast:review.slowerReplay")}
              </button>
              <button
                type="button"
                onClick={handleStillUnclear}
                disabled={!contextReviewSessionId}
                className="rounded-2xl border border-border bg-surface-canvas/80 px-4 py-3 text-[11px] font-semibold uppercase tracking-[0.14em] text-text-secondary disabled:cursor-not-allowed disabled:opacity-60 sm:text-xs sm:tracking-[0.18em]"
              >
                {t("podcast:review.stillUnclear")}
              </button>
            </div>
          </section>
        )}
      </main>

      <ConfirmDialog
        isOpen={isAbandonConfirmOpen}
        onClose={() => setIsAbandonConfirmOpen(false)}
        title={t("podcast:review.abandonPodcastTitle")}
        message={t("podcast:review.abandonResetMessage")}
        confirmText={t("podcast:review.abandon")}
        confirmVariant="danger"
        confirmDisabled={
          submitting || previewItem !== undefined || sessionId == null
        }
        onConfirm={() => {
          setIsAbandonConfirmOpen(false);
          void handleAbandonReview();
        }}
      />
    </div>
  );
}
