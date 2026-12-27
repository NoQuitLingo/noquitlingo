import { authService } from "@noquitlingo/api";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import {
  contentReviewApi,
  isLearningSessionId,
  type LearningVersion,
} from "@noquitlingo/api";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useLocalSearchParams, useRouter } from "expo-router";
import { AlertTriangle } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Text, TouchableOpacity, View } from "react-native";

import { SafeScreen } from "../../../components/ui/SafeScreen";
import { BackArrowIcon } from "../../../components/ui/DirectionalIcons";
import { SurfaceCard } from "../../../components/ui/SurfaceCard";
import { showNativeAlert } from "../../../components/ui/nativeDialog";
import { showNativeNotice } from "../../../components/ui/nativeNotice";
import { mobileRoutes } from "../../../navigation/routes";
import { trackScreenView } from "../../../utils/analyticsTracker";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../utils/mobileActionFailure";
import { PodcastReviewBody } from "../components/PodcastReviewParts";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

type PodcastReviewItem = {
  learning_version?: LearningVersion;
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
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const { formatMessage, t } = useI18n();
  const router = useRouter();
  const { itemId } = useLocalSearchParams<{ itemId?: string }>();
  const [item, setItem] = useState<PodcastReviewItem | null>(null);
  const [signals, setSignals] = useState<PodcastReviewSignal[]>([]);
  const [sessionId, setSessionId] = useState<number | string | null>(null);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [completedSignalKeys, setCompletedSignalKeys] = useState<string[]>([]);
  const [sessionFailCounts, setSessionFailCounts] = useState<
    Record<string, number>
  >({});
  const [revealedKeys, setRevealedKeys] = useState<Set<string>>(new Set());
  const [contextVisibleKeys, setContextVisibleKeys] = useState<Set<string>>(
    new Set(),
  );
  const [reviewComplete, setReviewComplete] = useState(false);
  const [loading, setLoading] = useState(true);
  const [progressReady, setProgressReady] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [progressSaveAttempt, setProgressSaveAttempt] = useState(0);
  const [progressSaveFailed, setProgressSaveFailed] = useState(false);

  const activeSignal = signals[currentIndex] || null;
  const activeSignalKey = activeSignal ? getSignalKey(activeSignal) : null;
  const activeRevealed = activeSignalKey
    ? revealedKeys.has(activeSignalKey)
    : false;
  const activeContextVisible = activeSignalKey
    ? contextVisibleKeys.has(activeSignalKey)
    : false;

  const highDifficultyCount = useMemo(
    () =>
      signals.filter(
        (signal) => (sessionFailCounts[getSignalKey(signal)] || 0) >= 2,
      ).length,
    [sessionFailCounts, signals],
  );

  const progressState = useMemo<PodcastReviewProgressState>(
    () => ({
      review_type: "podcast_episode",
      active_signal_key:
        !reviewComplete && activeSignal ? getSignalKey(activeSignal) : null,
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
      setError(describeMessage("podcast:review.missingItem"));
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);
    void Promise.all([
      contentReviewApi.getItem<PodcastReviewItem>(itemId),
      contentReviewApi.getSignals<PodcastReviewSignal>(itemId),
    ])
      .then(([nextItem, nextSignals]) => {
        if (cancelled) return;
        setItem(nextItem);
        setSignals(nextSignals || []);
      })
      .catch((loadError) => {
        reportMobileActionFailure(loadError, {
          operation: "podcast.review.load",
        });
        if (!cancelled) {
          setError(
            getMobileActionFailureFeedback(loadError, {
              titleDescriptor: describeMessage(
                "podcast:review.unavailableTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:review.unavailableMessage",
              ),
            }).messageDescriptor,
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [itemId, loadAttempt]);

  useEffect(() => {
    if (!itemId || sessionId != null || loading || signals.length === 0) {
      return;
    }

    let cancelled = false;
    setProgressReady(false);
    void contentReviewApi
      .startSession<PodcastReviewProgressState>(itemId, item?.learning_version)
      .then((response) => {
        if (cancelled) return;
        const nextSessionId = response.review_session_id;
        if (!isLearningSessionId(nextSessionId)) {
          throw new Error("Missing review_session_id");
        }
        const resumeState = resolveResumeState({
          signals,
          progressState: response.progress_state,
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
        reportMobileActionFailure(startError, {
          operation: "podcast.review.session.start",
        });
        if (!cancelled) {
          setError(
            getMobileActionFailureFeedback(startError, {
              titleDescriptor: describeMessage(
                "podcast:review.unavailableTitle",
              ),
              messageDescriptor: describeMessage(
                "podcast:review.startUnavailableMessage",
              ),
            }).messageDescriptor,
          );
        }
      });

    return () => {
      cancelled = true;
    };
  }, [itemId, item?.learning_version, loading, sessionId, signals]);

  useEffect(() => {
    if (
      !itemId ||
      sessionId == null ||
      !progressReady ||
      loading ||
      signals.length === 0
    ) {
      return;
    }

    let cancelled = false;
    const timer = setTimeout(() => {
      void contentReviewApi
        .saveSessionProgress<PodcastReviewProgressState>(itemId, sessionId, {
          progress_state: progressState,
        })
        .then(() => {
          if (!cancelled) setProgressSaveFailed(false);
        })
        .catch((saveError) => {
          reportMobileActionFailure(saveError, {
            operation: "podcast.review.progress.save",
            severity: "warning",
          });
          if (!cancelled) setProgressSaveFailed(true);
        });
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [
    itemId,
    loading,
    progressReady,
    progressSaveAttempt,
    progressState,
    sessionId,
    signals.length,
  ]);

  const revealCurrent = () => {
    if (!activeSignalKey) return;
    setRevealedKeys((prev) => new Set(prev).add(activeSignalKey));
  };

  const markStillUnclear = () => {
    if (!activeSignalKey || submitting) return;
    playMobileHaptic("confirm");
    setSessionFailCounts((prev) => ({
      ...prev,
      [activeSignalKey]: (prev[activeSignalKey] || 0) + 1,
    }));
    setRevealedKeys((prev) => new Set(prev).add(activeSignalKey));
    setContextVisibleKeys((prev) => new Set(prev).add(activeSignalKey));
  };

  const moveNext = () => {
    if (!activeSignal || submitting) return;
    playMobileHaptic("confirm");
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
    if (!itemId || sessionId == null || submitting) return;
    const current = authService.captureRuntimeGuard();
    setSubmitting(true);
    try {
      await contentReviewApi.completeItem(itemId, {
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
      playMobileHaptic("complete", current);
      showNativeNotice({
        message: describeMessage("podcast:review.completeTitle"),
        tone: "success",
      });
      backToPodcastReview();
    } catch (completeError) {
      reportMobileActionFailure(completeError, {
        operation: "podcast.review.complete",
      });
      void showNativeAlert(
        getMobileActionFailureFeedback(completeError, {
          titleDescriptor: describeMessage("podcast:review.notCompletedTitle"),
          messageDescriptor: describeMessage(
            "podcast:review.notCompletedMessage",
          ),
        }),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const abandonReview = async () => {
    if (!itemId || sessionId == null) return;

    setSubmitting(true);
    try {
      await contentReviewApi.abandonItem(itemId, {
        review_session_id: sessionId,
        result_summary: {
          high_difficulty_count: highDifficultyCount,
          reviewed_sentence_count: signals.length,
          reason: "manual_abandon",
        },
      });
      backToPodcastReview();
    } catch (abandonError) {
      reportMobileActionFailure(abandonError, {
        operation: "podcast.review.abandon",
      });
      void showNativeAlert(
        getMobileActionFailureFeedback(abandonError, {
          titleDescriptor: describeMessage("podcast:review.stillOpenTitle"),
          messageDescriptor: describeMessage("podcast:review.stillOpenMessage"),
        }),
      );
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <SafeScreen className="items-center justify-center">
        <ActivityIndicator size="large" color={colors.text.primary} />
        <Text className="mt-3 text-xs uppercase tracking-widest text-text-muted">
          {t("podcast:review.loading")}
        </Text>
      </SafeScreen>
    );
  }

  if (error || !item || signals.length === 0) {
    const hasLoadFailure = Boolean(error || !item);
    return (
      <SafeScreen className="p-5">
        <TouchableOpacity
          accessibilityLabel={t("podcast:review.back")}
          accessibilityRole="button"
          className="flex-row items-center gap-2 py-3"
          onPress={backToPodcastReview}
        >
          <BackArrowIcon size={16} color={colors.text.muted} />
          <Text className="text-text-muted text-xs uppercase tracking-widest">
            {t("podcast:review.backShort")}
          </Text>
        </TouchableOpacity>
        <SurfaceCard variant="glass" className="rounded-3xl p-5 mt-6">
          <AlertTriangle size={24} color={colors.status.warning} />
          <Text className="text-2xl font-serif font-bold text-text-primary mt-4">
            {t(
              hasLoadFailure
                ? "podcast:review.unavailableTitle"
                : "podcast:review.nothingTitle",
            )}
          </Text>
          <Text
            accessibilityLiveRegion={hasLoadFailure ? "polite" : undefined}
            accessibilityRole={hasLoadFailure ? "alert" : undefined}
            className="text-text-secondary mt-2 leading-5"
          >
            {error ? formatMessage(error) : t("podcast:review.nothingMessage")}
          </Text>
          {hasLoadFailure && itemId ? (
            <TouchableOpacity
              accessibilityRole="button"
              className="mt-4 self-start rounded-xl bg-action-primary-bg px-4 py-3"
              onPress={() => {
                setItem(null);
                setSignals([]);
                setSessionId(null);
                setProgressReady(false);
                setLoadAttempt((attempt) => attempt + 1);
              }}
            >
              <Text className="text-sm font-semibold text-text-inverse">
                {t("podcast:actions.tryAgain")}
              </Text>
            </TouchableOpacity>
          ) : null}
        </SurfaceCard>
      </SafeScreen>
    );
  }

  return (
    <SafeScreen>
      <View
        className="px-5 py-4 border-b border-border-default bg-surface-card"
        style={nativeWindFallbacks.borderBottomDefault}
      >
        <View className="flex-row items-center gap-3">
          <TouchableOpacity
            className="h-10 w-10 rounded-2xl bg-surface-raised border border-border-default items-center justify-center"
            style={nativeWindFallbacks.borderDefault}
            onPress={backToPodcastReview}
          >
            <BackArrowIcon size={16} color={colors.text.secondary} />
          </TouchableOpacity>
          <View className="flex-1">
            <Text className="text-[10px] uppercase tracking-widest text-text-muted font-bold">
              {t("podcast:review.title")}
            </Text>
            <Text
              className="text-xl font-serif font-bold text-text-primary"
              numberOfLines={1}
            >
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

      {progressSaveFailed ? (
        <View
          accessibilityLiveRegion="polite"
          accessibilityRole="alert"
          className="mx-5 mt-4 rounded-2xl border border-border-default bg-surface-card p-4"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-sm font-semibold text-text-primary">
            {t("podcast:review.progressNotSavedTitle")}
          </Text>
          <Text className="mt-1 text-sm leading-5 text-text-secondary">
            {t("podcast:review.progressNotSavedMessage")}
          </Text>
          <TouchableOpacity
            accessibilityRole="button"
            className="mt-3 self-start rounded-xl bg-action-primary-bg px-4 py-2"
            onPress={() => setProgressSaveAttempt((attempt) => attempt + 1)}
          >
            <Text className="text-sm font-semibold text-text-inverse">
              {t("podcast:actions.tryAgain")}
            </Text>
          </TouchableOpacity>
        </View>
      ) : null}

      <PodcastReviewBody
        currentCount={Math.min(
          completedSignalKeys.length + (reviewComplete ? 0 : 1),
          signals.length,
        )}
        totalCount={signals.length}
        hardAgainCount={highDifficultyCount}
        reviewComplete={reviewComplete}
        sentenceNumber={currentIndex + 1}
        signal={activeSignal}
        revealed={activeRevealed}
        contextVisible={activeContextVisible}
        submitting={submitting}
        sessionReady={sessionId != null}
        onReveal={revealCurrent}
        onStillUnclear={markStillUnclear}
        onGotIt={moveNext}
        onSaveSchedule={() => void completeReview()}
        onAbandon={() => void abandonReview()}
      />
    </SafeScreen>
  );
}
