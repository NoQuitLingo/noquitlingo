import { apiGet, apiPost, apiPut } from "@lumoralingo/api";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Eye,
  HelpCircle,
  RotateCcw,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  Text,
  TouchableOpacity,
  View,
} from "react-native";

import { SafeScreen } from "../../../components/ui/SafeScreen";
import { SurfaceCard } from "../../../components/ui/SurfaceCard";
import { mobileRoutes } from "../../../navigation/routes";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { trackScreenView } from "../../../utils/analyticsTracker";

type PodcastReviewItem = {
  id: number;
  title: string;
  subtitle?: string | null;
  content_scope_id?: string;
  metadata?: Record<string, unknown>;
};

type PodcastReviewSignal = {
  id: number;
  signal_key?: string;
  sentence_text: string;
  sentence_index: number;
  review_fail_count: number;
  start_time_seconds?: number | null;
  end_time_seconds?: number | null;
};

type PodcastReviewProgressState = {
  review_type: "podcast_episode";
  active_signal_key?: string | null;
  completed_signal_keys?: string[];
  session_fail_counts?: Record<string, number>;
  revealed_signal_keys?: string[];
  context_visible_signal_keys?: string[];
  review_complete?: boolean;
};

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
    if (!nextKey) continue;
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
    if (!completedSet.has(getSignalKey(signals[index]))) return index;
  }
  for (let index = 0; index < signals.length; index += 1) {
    if (!completedSet.has(getSignalKey(signals[index]))) return index;
  }
  return -1;
};

const resolveResumeState = ({
  signals,
  progressState,
}: {
  signals: PodcastReviewSignal[];
  progressState?: PodcastReviewProgressState | null;
}) => {
  const completedSignalKeys = normalizeSignalKeys(
    progressState?.completed_signal_keys,
  );
  const revealedSignalKeys = normalizeSignalKeys(progressState?.revealed_signal_keys);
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
  const activeIndex = activeSignalKey
    ? signals.findIndex((signal) => getSignalKey(signal) === activeSignalKey)
    : -1;
  const firstIncompleteIndex = findFirstIncompleteSignalIndex(
    signals,
    completedSignalKeys,
  );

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
    revealedSignalKeys,
    contextVisibleSignalKeys,
    sessionFailCounts,
    reviewComplete,
  };
};

export default function PodcastReviewScreen() {
  const router = useRouter();
  const { itemId } = useLocalSearchParams<{ itemId?: string }>();
  const [item, setItem] = useState<PodcastReviewItem | null>(null);
  const [signals, setSignals] = useState<PodcastReviewSignal[]>([]);
  const [sessionId, setSessionId] = useState<number | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [completedSignalKeys, setCompletedSignalKeys] = useState<string[]>([]);
  const [sessionFailCounts, setSessionFailCounts] = useState<Record<string, number>>({});
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(new Set());
  const [contextVisibleKeys, setContextVisibleKeys] = useState<Set<string>>(new Set());
  const [reviewComplete, setReviewComplete] = useState(false);
  const [loading, setLoading] = useState(true);
  const [progressReady, setProgressReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const activeSignal = signals[currentIndex] || null;
  const activeSignalKey = activeSignal ? getSignalKey(activeSignal) : null;
  const activeRevealed = activeSignalKey ? revealedKeys.has(activeSignalKey) : false;
  const activeContextVisible = activeSignalKey
    ? contextVisibleKeys.has(activeSignalKey)
    : false;

  const highDifficultyCount = useMemo(
    () =>
      signals.filter((signal) => (sessionFailCounts[getSignalKey(signal)] || 0) >= 2)
        .length,
    [sessionFailCounts, signals],
  );

  const progressState = useMemo<PodcastReviewProgressState>(
    () => ({
      review_type: "podcast_episode",
      active_signal_key: !reviewComplete && activeSignal ? getSignalKey(activeSignal) : null,
      completed_signal_keys: normalizeSignalKeys(completedSignalKeys),
      session_fail_counts: normalizeSessionFailCounts(sessionFailCounts),
      revealed_signal_keys: normalizeSignalKeys(revealedKeys),
      context_visible_signal_keys: normalizeSignalKeys(contextVisibleKeys),
      review_complete: reviewComplete,
    }),
    [
      activeSignal,
      completedSignalKeys,
      contextVisibleKeys,
      revealedKeys,
      reviewComplete,
      sessionFailCounts,
    ],
  );

  const backToPodcastReview = useCallback(() => {
    router.replace(mobileRoutes.tabReview({ tab: "podcast" }) as never);
  }, [router]);

  useEffect(() => {
    trackScreenView("podcast_review", { item_id: itemId });
  }, [itemId]);

  useEffect(() => {
    if (!itemId) {
      setLoading(false);
      setError("Missing podcast review item.");
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    void Promise.all([
      apiGet(`/api/content-review/items/${itemId}`) as Promise<PodcastReviewItem>,
      apiGet(`/api/content-review/items/${itemId}/signals`) as Promise<
        PodcastReviewSignal[]
      >,
    ])
      .then(([nextItem, nextSignals]) => {
        if (cancelled) return;
        setItem(nextItem);
        setSignals(nextSignals || []);
      })
      .catch((loadError) => {
        console.error("Failed to load mobile podcast review", loadError);
        if (!cancelled) setError("Podcast review could not be loaded.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [itemId]);

  useEffect(() => {
    if (!itemId || sessionId != null || loading || signals.length === 0) {
      return;
    }

    let cancelled = false;
    setProgressReady(false);
    void apiPost(`/api/content-review/items/${itemId}/sessions`, {})
      .then((response) => {
        if (cancelled) return;
        const sessionResponse = response as {
          review_session_id?: number;
          progress_state?: PodcastReviewProgressState | null;
        };
        const nextSessionId = Number(sessionResponse.review_session_id);
        if (!Number.isFinite(nextSessionId)) {
          throw new Error("Missing review_session_id");
        }
        const resumeState = resolveResumeState({
          signals,
          progressState: sessionResponse.progress_state,
        });
        setSessionId(nextSessionId);
        setCurrentIndex(resumeState.currentIndex);
        setCompletedSignalKeys(resumeState.completedSignalKeys);
        setSessionFailCounts(resumeState.sessionFailCounts);
        setRevealedKeys(new Set(resumeState.revealedSignalKeys));
        setContextVisibleKeys(new Set(resumeState.contextVisibleSignalKeys));
        setReviewComplete(resumeState.reviewComplete);
        setProgressReady(true);
      })
      .catch((startError) => {
        console.error("Failed to start mobile podcast review session", startError);
        if (!cancelled) setError("Podcast review session could not be started.");
      });

    return () => {
      cancelled = true;
    };
  }, [itemId, loading, sessionId, signals]);

  useEffect(() => {
    if (!itemId || sessionId == null || !progressReady || loading || signals.length === 0) {
      return;
    }

    const timer = setTimeout(() => {
      void apiPut(`/api/content-review/items/${itemId}/sessions/${sessionId}/progress`, {
        progress_state: progressState,
      }).catch((saveError) => {
        console.warn("Failed to save mobile podcast review progress", saveError);
      });
    }, 350);

    return () => clearTimeout(timer);
  }, [itemId, loading, progressReady, progressState, sessionId, signals.length]);

  const revealCurrent = () => {
    if (!activeSignalKey) return;
    setRevealedKeys((prev) => new Set(prev).add(activeSignalKey));
  };

  const markStillUnclear = () => {
    if (!activeSignalKey) return;
    setSessionFailCounts((prev) => ({
      ...prev,
      [activeSignalKey]: (prev[activeSignalKey] || 0) + 1,
    }));
    setRevealedKeys((prev) => new Set(prev).add(activeSignalKey));
    setContextVisibleKeys((prev) => new Set(prev).add(activeSignalKey));
  };

  const moveNext = () => {
    if (!activeSignal) return;
    const nextCompletedSignalKeys = normalizeSignalKeys([
      ...completedSignalKeys,
      getSignalKey(activeSignal),
    ]);
    const nextIndex = findNextIncompleteSignalIndex(
      signals,
      nextCompletedSignalKeys,
      currentIndex,
    );
    setCompletedSignalKeys(nextCompletedSignalKeys);
    if (nextIndex < 0) {
      setReviewComplete(true);
      return;
    }
    setReviewComplete(false);
    setCurrentIndex(nextIndex);
  };

  const completeReview = async () => {
    if (!itemId || sessionId == null) return;
    setSubmitting(true);
    try {
      await apiPost(`/api/content-review/items/${itemId}/complete`, {
        review_session_id: sessionId,
        signal_count: highDifficultyCount,
        signals: signals
          .map((signal) => {
            const failCount = sessionFailCounts[getSignalKey(signal)] || 0;
            if (failCount <= 0) return null;
            return {
              signal_type: "podcast_unclear_sentence",
              signal_key: getSignalKey(signal),
              sentence_index: signal.sentence_index,
              sentence_text: signal.sentence_text,
              review_fail_count: failCount,
              mark_count: 0,
              start_time_seconds: signal.start_time_seconds,
              end_time_seconds: signal.end_time_seconds,
              metadata: {},
            };
          })
          .filter(Boolean),
        result_summary: {
          high_difficulty_count: highDifficultyCount,
          reviewed_sentence_count: signals.length,
        },
      });
      Alert.alert("Saved", "Podcast review schedule updated.");
      backToPodcastReview();
    } catch (completeError) {
      console.error("Failed to complete mobile podcast review", completeError);
      Alert.alert("Failed", "Could not complete podcast review.");
    } finally {
      setSubmitting(false);
    }
  };

  const abandonReview = () => {
    if (!itemId || sessionId == null) return;
    Alert.alert(
      "Abandon review?",
      "This resets the podcast review item back to stage 0.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Abandon",
          style: "destructive",
          onPress: async () => {
            setSubmitting(true);
            try {
              await apiPost(`/api/content-review/items/${itemId}/abandon`, {
                review_session_id: sessionId,
                result_summary: {
                  high_difficulty_count: highDifficultyCount,
                  reviewed_sentence_count: signals.length,
                  reason: "manual_abandon",
                },
              });
              backToPodcastReview();
            } catch (abandonError) {
              console.error("Failed to abandon mobile podcast review", abandonError);
              Alert.alert("Failed", "Could not abandon podcast review.");
            } finally {
              setSubmitting(false);
            }
          },
        },
      ],
    );
  };

  if (loading) {
    return (
      <SafeScreen className="items-center justify-center">
        <ActivityIndicator size="large" color="#1b1f24" />
        <Text className="mt-3 text-xs uppercase tracking-widest text-text-muted">
          Loading Podcast Review
        </Text>
      </SafeScreen>
    );
  }

  if (error || !item || signals.length === 0) {
    return (
      <SafeScreen className="p-5">
        <TouchableOpacity className="flex-row items-center gap-2 py-3" onPress={backToPodcastReview}>
          <ArrowLeft size={16} color="#6b7280" />
          <Text className="text-text-muted text-xs uppercase tracking-widest">Back</Text>
        </TouchableOpacity>
        <SurfaceCard variant="glass" className="rounded-3xl p-5 mt-6">
          <AlertTriangle size={24} color="#b26a00" />
          <Text className="text-2xl font-serif font-bold text-text-primary mt-4">
            Podcast review unavailable
          </Text>
          <Text className="text-text-secondary mt-2 leading-5">
            {error || "This episode has no reviewable difficult sentences yet."}
          </Text>
        </SurfaceCard>
      </SafeScreen>
    );
  }

  return (
    <SafeScreen>
      <View
        className="px-5 py-4 border-b border-border-default bg-bg-surface"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View className="flex-row items-center gap-3">
          <TouchableOpacity
            className="h-10 w-10 rounded-2xl bg-bg-elevated border border-border-default items-center justify-center"
            style={nativeWindFallbacks.borderDefault}
            onPress={backToPodcastReview}
          >
            <ArrowLeft size={16} color="#4b5563" />
          </TouchableOpacity>
          <View className="flex-1">
            <Text className="text-[10px] uppercase tracking-widest text-text-muted font-bold">
              Podcast Review
            </Text>
            <Text className="text-xl font-serif font-bold text-text-primary" numberOfLines={1}>
              {item.title}
            </Text>
            {item.subtitle ? (
              <Text className="text-xs text-text-secondary" numberOfLines={1}>
                {item.subtitle}
              </Text>
            ) : null}
          </View>
        </View>
      </View>

      <ScrollView
        className="flex-1"
        contentContainerStyle={{ padding: 16, paddingBottom: 36 }}
        showsVerticalScrollIndicator={false}
      >
        <View className="flex-row gap-3 mb-4">
          <View
            className="flex-1 rounded-2xl bg-bg-surface border border-border-default p-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-[10px] uppercase tracking-widest text-text-muted">
              Progress
            </Text>
            <Text className="text-2xl font-serif font-bold text-text-primary mt-1">
              {Math.min(completedSignalKeys.length + (reviewComplete ? 0 : 1), signals.length)} / {signals.length}
            </Text>
          </View>
          <View
            className="flex-1 rounded-2xl bg-bg-surface border border-border-default p-3"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-[10px] uppercase tracking-widest text-text-muted">
              Hard Again
            </Text>
            <Text className="text-2xl font-serif font-bold text-text-primary mt-1">
              {highDifficultyCount}
            </Text>
          </View>
        </View>

        {reviewComplete ? (
          <SurfaceCard variant="glass" className="rounded-3xl p-5">
            <CheckCircle2 size={32} color="#166534" />
            <Text className="text-2xl font-serif font-bold text-text-primary mt-4">
              Review pass complete
            </Text>
            <Text className="text-text-secondary mt-2 leading-5">
              Save the session to update this episode's next review schedule.
            </Text>
            <TouchableOpacity
              className="mt-5 rounded-2xl bg-accent-primary px-4 py-4 items-center"
              onPress={() => void completeReview()}
              disabled={submitting}
            >
              <Text className="text-text-inverse text-xs font-bold uppercase tracking-widest">
                Save Schedule
              </Text>
            </TouchableOpacity>
          </SurfaceCard>
        ) : (
          <SurfaceCard variant="glass" className="rounded-3xl p-5">
            <Text className="text-[10px] uppercase tracking-widest text-text-muted font-bold">
              Sentence {currentIndex + 1}
            </Text>
            <Text className="text-2xl font-serif font-bold text-text-primary leading-9 mt-4">
              {activeRevealed ? activeSignal?.sentence_text : "Tap Reveal when you are ready."}
            </Text>
            {!activeRevealed ? (
              <Text className="text-text-secondary mt-3 leading-5">
                Try to recall why this podcast sentence was marked unclear before
                revealing the transcript.
              </Text>
            ) : null}

            {activeContextVisible ? (
              <View
                className="mt-5 rounded-2xl bg-bg-elevated border border-border-default p-4"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-[10px] uppercase tracking-widest text-text-muted mb-2">
                  Context
                </Text>
                <Text className="text-text-secondary text-sm leading-5">
                  Start {Math.max(0, Math.floor(activeSignal?.start_time_seconds || 0))}s
                  {activeSignal?.end_time_seconds != null
                    ? ` · End ${Math.floor(activeSignal.end_time_seconds)}s`
                    : ""}
                </Text>
              </View>
            ) : null}

            <View className="flex-row flex-wrap gap-2 mt-6">
              <TouchableOpacity
                className="px-4 py-3 rounded-2xl bg-bg-elevated border border-border-default flex-row items-center"
                style={nativeWindFallbacks.borderDefault}
                onPress={revealCurrent}
              >
                <Eye size={14} color="#4b5563" />
                <Text className="ml-2 text-text-secondary text-xs font-bold uppercase">
                  Reveal
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                className="px-4 py-3 rounded-2xl bg-accent-warning/10 border border-accent-warning/30 flex-row items-center"
                style={nativeWindFallbacks.warningSoft}
                onPress={markStillUnclear}
              >
                <HelpCircle size={14} color="#b26a00" />
                <Text className="ml-2 text-accent-warning text-xs font-bold uppercase">
                  Still Unclear
                </Text>
              </TouchableOpacity>
              <TouchableOpacity
                className="px-4 py-3 rounded-2xl bg-accent-primary flex-row items-center"
                onPress={moveNext}
              >
                <CheckCircle2 size={14} color="#ffffff" />
                <Text className="ml-2 text-text-inverse text-xs font-bold uppercase">
                  Got It
                </Text>
              </TouchableOpacity>
            </View>
          </SurfaceCard>
        )}

        <TouchableOpacity
          className="mt-4 rounded-2xl bg-bg-surface border border-border-default px-4 py-4 flex-row items-center justify-center"
          style={nativeWindFallbacks.borderDefault}
          onPress={abandonReview}
          disabled={submitting || sessionId == null}
        >
          <RotateCcw size={14} color="#6b7280" />
          <Text className="ml-2 text-text-secondary text-xs font-bold uppercase tracking-widest">
            Abandon Review
          </Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeScreen>
  );
}
