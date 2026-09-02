import {
  podcastReviewApi,
  readingReviewApi,
  reviewApi,
} from "@lumoralingo/api";
import { useSettingsStore } from "@lumoralingo/store";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Image } from "expo-image";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  Brain,
  CheckCircle2,
  Headphones,
  RotateCcw,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SafeScreen } from "../../../components/ui/SafeScreen";
import { useProtectedImageAuthToken } from "../../../hooks/useProtectedImageAuthToken";
import { useActiveMobilePersistenceScopeKey } from "../../../lib/useActiveMobilePersistenceScopeKey";
import { mobileRoutes } from "../../../navigation/routes";
import { rgbaToken } from "../../../styles/tokens";
import { trackScreenView } from "../../../utils/analyticsTracker";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../../utils/mobileActionFailure";
import { buildSourceCoverImageSource } from "../../sources/sourceCoverImage";
import { resolveSourceLargeCoverUrl } from "../../sources/sourceCoverUrl";
import { flushPendingPodcastClipUploads } from "../../podcast/podcastClipUploadQueue";
import {
  REVIEW_MODE_ORDER,
  normalizeReviewTab,
  selectReviewMode,
  type ReviewDueCounts,
  type ReviewModeId,
} from "../reviewModeSelection";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

type SentencePreviewItem = {
  id: number | string;
  sentence_text: string;
  source_title?: string | null;
  chapter_title?: string | null;
  cover_url?: string | null;
};

type ReviewItemMetadata = Record<string, unknown>;

type ReviewHubMediaItem = {
  id: number | string;
  title: string;
  subtitle?: string | null;
  thumbnail_url?: string | null;
  cover_url?: string | null;
  cover?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
  metadata?: ReviewItemMetadata | null;
  metadata_json?: ReviewItemMetadata | null;
};

type ReadingReviewHubItem = ReviewHubMediaItem & {
  unit_source_id: string;
  due_at?: string | null;
};

type ReviewHubData = {
  sentence: {
    dueCount: number;
    items: SentencePreviewItem[];
  };
  reading: {
    dueCount: number;
    totalCount: number;
    items: ReadingReviewHubItem[];
  };
  podcast: {
    dueCount: number;
    newCount: number;
    pendingSyncCount: number;
    uploadFailedCount: number;
    items: ReviewHubMediaItem[];
  };
};

export type ReviewModeCardData = {
  id: ReviewModeId;
  title: string;
  eyebrow: string;
  description: string;
  emptyTitle: string;
  emptyDescription: string;
  dueCount: number;
  startLabel: string;
  fallbackLabel: string;
  countLabel?: string;
  clearActionLabel?: string;
  emptyStatusLabel?: string;
  pendingSyncCount?: number;
  uploadFailedCount?: number;
  icon: typeof Brain;
  onStart: () => void;
  onRetrySync?: () => void;
};

const EMPTY_DATA: ReviewHubData = {
  sentence: { dueCount: 0, items: [] },
  reading: { dueCount: 0, totalCount: 0, items: [] },
  podcast: {
    dueCount: 0,
    newCount: 0,
    pendingSyncCount: 0,
    uploadFailedCount: 0,
    items: [],
  },
};

const DEFAULT_REVIEW_COVER_ASPECT_RATIO = 2 / 3;
const REVIEW_COVER_WIDTH = 220;
const REVIEW_MODE_SWIPE_THRESHOLD = 36;
const REVIEW_MODE_SWIPE_VELOCITY = 520;
const REVIEW_MODE_PAN_ACTIVATION = 10;
const REVIEW_MODE_PAN_VERTICAL_FAIL = 18;
const REVIEW_MODE_EDGE_RESISTANCE = 0.25;
const REVIEW_MODE_SPRING = {
  damping: 28,
  mass: 0.75,
  overshootClamping: true,
  stiffness: 420,
};

const reviewCoverBadgeTextClass =
  "text-[10px] font-semibold uppercase tracking-wide text-text-primary";

const metadataObject = (item?: ReviewHubMediaItem | null) =>
  item?.metadata || item?.metadata_json || null;

const metadataString = (
  item: ReviewHubMediaItem | null | undefined,
  key: string,
) => {
  const metadata = metadataObject(item);
  const value = metadata?.[key];
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
};

const contentCoverUrl = (item?: ReviewHubMediaItem | null) => {
  const metadata = metadataObject(item);
  return resolveSourceLargeCoverUrl({
    cover:
      item?.cover ||
      (metadata && typeof metadata.cover === "object"
        ? (metadata.cover as ReviewHubMediaItem["cover"])
        : null),
    image_url:
      item?.cover?.image_url ||
      (typeof metadata?.image_url === "string" ? metadata.image_url : null),
    thumbnail_url:
      item?.thumbnail_url ||
      (typeof metadata?.thumbnail_url === "string"
        ? metadata.thumbnail_url
        : null),
    cover_url:
      item?.cover_url ||
      (typeof metadata?.cover_url === "string" ? metadata.cover_url : null),
  });
};

const sentenceCoverUrl = (item?: SentencePreviewItem | null) =>
  item ? resolveSourceLargeCoverUrl(item) : undefined;

const sentencePreviewTitle = (item?: SentencePreviewItem | null) => {
  const text = item?.sentence_text?.trim();
  return text || "Sentence Review";
};

const imageLoadAspectRatio = (event: unknown) => {
  const candidate = event as
    | {
        source?: { width?: unknown; height?: unknown };
        nativeEvent?: {
          width?: unknown;
          height?: unknown;
          source?: { width?: unknown; height?: unknown };
        };
      }
    | null
    | undefined;
  const source =
    candidate?.source ??
    candidate?.nativeEvent?.source ??
    candidate?.nativeEvent;
  const width = Number(source?.width || 0);
  const height = Number(source?.height || 0);
  if (
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return width / height;
};

const toDueCounts = (data: ReviewHubData): ReviewDueCounts => ({
  sentence: data.sentence.dueCount,
  reading: data.reading.dueCount,
  podcast:
    data.podcast.dueCount +
    data.podcast.newCount +
    data.podcast.pendingSyncCount +
    data.podcast.uploadFailedCount,
});

export default function ReviewHubScreen() {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedReviewHubStyles = useThemedStyles(reviewHubStyles);
  const router = useRouter();
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const insets = useSafeAreaInsets();
  const podcastScopeKey = useActiveMobilePersistenceScopeKey();
  const lastReviewMode = useSettingsStore((state) => state.lastReviewMode);
  const setLastReviewMode = useSettingsStore(
    (state) => state.setLastReviewMode,
  );
  const { accessToken: imageAuthToken, syncAccessToken: syncImageAuthToken } =
    useProtectedImageAuthToken();
  const [data, setData] = useState<ReviewHubData>(EMPTY_DATA);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [warning, setWarning] = useState<string | null>(null);
  const [selectedMode, setSelectedMode] = useState<ReviewModeId | null>(null);
  const [panelWidth, setPanelWidth] = useState(0);
  const appliedUrlModeRef = useRef<ReviewModeId | null>(null);
  const stripTranslateX = useSharedValue(0);
  const animatedModeChangeRef = useRef(false);

  const urlMode = normalizeReviewTab(tab);

  useEffect(() => {
    trackScreenView("review_hub");
  }, []);

  useFocusEffect(
    useCallback(() => {
      void syncImageAuthToken();
    }, [syncImageAuthToken]),
  );

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    setWarning(null);
    try {
      const [sentenceResult, readingResult, podcastResult] =
        await Promise.allSettled([
          reviewApi.getQueue(4) as Promise<{
            count?: number;
            items?: SentencePreviewItem[];
          }>,
          readingReviewApi.getQueue(20),
          podcastReviewApi.getInventory(),
        ]);

      const results = [sentenceResult, readingResult, podcastResult];
      const failedResults = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (failedResults.length === results.length) {
        throw failedResults[0]?.reason;
      }
      if (failedResults.length > 0) {
        reportMobileActionFailure(failedResults[0]?.reason, {
          operation: "review_hub.queues.refresh_partial",
          severity: "warning",
        });
        setWarning(
          "Some review queues couldn't be refreshed. Existing items are still shown.",
        );
      }

      setData((current) => {
        const podcast =
          podcastResult.status === "fulfilled" ? podcastResult.value : null;
        return {
          sentence:
            sentenceResult.status === "fulfilled"
              ? {
                  dueCount: sentenceResult.value.count || 0,
                  items: sentenceResult.value.items || [],
                }
              : current.sentence,
          reading:
            readingResult.status === "fulfilled"
              ? {
                  dueCount: readingResult.value.due_count || 0,
                  totalCount: readingResult.value.total_count || 0,
                  items: readingResult.value.items || [],
                }
              : current.reading,
          podcast: podcast
            ? {
                dueCount: podcast.due_count || 0,
                newCount: podcast.new_count || 0,
                pendingSyncCount: podcast.pending_sync_count || 0,
                uploadFailedCount: podcast.upload_failed_count || 0,
                items: [podcast.first_due_clip, podcast.first_new_clip]
                  .filter((item) => item != null)
                  .map((item) => ({
                    id: item.id,
                    title: item.title,
                    subtitle: item.source_title,
                    cover_url: `/api/podcast/episode/${item.episode_id}/artwork?variant=large`,
                  })),
              }
            : current.podcast,
        };
      });
    } catch (err) {
      reportMobileActionFailure(err, {
        operation: "review_hub.queues.load",
      });
      setError(
        getMobileActionFailureFeedback(err, {
          title: "Review unavailable",
          message: "We couldn't load your review queues. Try again.",
        }).message,
      );
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      if (!podcastScopeKey) {
        void loadData();
        return;
      }
      void flushPendingPodcastClipUploads(podcastScopeKey).finally(() => {
        void loadData();
      });
    }, [loadData, podcastScopeKey]),
  );

  // Active mode priority: URL tab, then the current selection, then the
  // recently used mode, then the first mode with due content. URL tabs are
  // applied when they first arrive; manual mode changes should not be pulled
  // back by the same stale query param after lastReviewMode updates.
  useEffect(() => {
    setSelectedMode((current) => {
      if (urlMode && appliedUrlModeRef.current !== urlMode) {
        appliedUrlModeRef.current = urlMode;
        return urlMode;
      }
      if (current) return current;
      return selectReviewMode(toDueCounts(data), null, lastReviewMode);
    });
  }, [urlMode, data, lastReviewMode]);

  // Remember the active mode so re-entering the hub restores it.
  useEffect(() => {
    if (selectedMode) {
      setLastReviewMode(selectedMode);
    }
  }, [selectedMode, setLastReviewMode]);

  useEffect(() => {
    if (!selectedMode || panelWidth <= 0) return;
    if (animatedModeChangeRef.current) {
      animatedModeChangeRef.current = false;
      return;
    }

    const nextIndex = REVIEW_MODE_ORDER.indexOf(selectedMode);
    if (nextIndex >= 0) {
      stripTranslateX.value = -nextIndex * panelWidth;
    }
  }, [panelWidth, selectedMode, stripTranslateX]);

  const resetPanelPosition = useCallback(() => {
    const currentIndex = selectedMode
      ? REVIEW_MODE_ORDER.indexOf(selectedMode)
      : -1;
    const targetX =
      currentIndex >= 0 && panelWidth > 0 ? -currentIndex * panelWidth : 0;
    stripTranslateX.value = withSpring(targetX, REVIEW_MODE_SPRING);
  }, [panelWidth, selectedMode, stripTranslateX]);

  const commitSettledMode = useCallback((nextMode: ReviewModeId) => {
    animatedModeChangeRef.current = true;
    setSelectedMode(nextMode);
  }, []);

  const selectModeWithMotion = useCallback(
    (nextMode: ReviewModeId) => {
      if (nextMode === selectedMode) return;

      const nextIndex = REVIEW_MODE_ORDER.indexOf(nextMode);
      if (nextIndex < 0) return;

      animatedModeChangeRef.current = true;
      setSelectedMode(nextMode);
      stripTranslateX.value = withSpring(
        -nextIndex * panelWidth,
        REVIEW_MODE_SPRING,
      );
    },
    [panelWidth, selectedMode, stripTranslateX],
  );

  const openSentenceReview = useCallback(() => {
    router.push(mobileRoutes.reviewQueue() as never);
  }, [router]);

  const openReadingReview = useCallback(
    (item?: ReadingReviewHubItem) => {
      if (!item) {
        router.push(mobileRoutes.readingIndex() as never);
        return;
      }

      const query = new URLSearchParams({
        review_item_id: String(item.id),
        review_mode: "content_review",
      });
      router.push(
        `/reading/${encodeURIComponent(item.unit_source_id)}?${query.toString()}` as never,
      );
    },
    [router],
  );

  const openPodcastReview = useCallback(() => {
    const queue = data.podcast.dueCount > 0 ? "due" : "new";
    router.push(mobileRoutes.podcastClipReview(queue) as never);
  }, [data.podcast.dueCount, router]);

  const retryPodcastClipSync = useCallback(() => {
    if (!podcastScopeKey) return;
    void flushPendingPodcastClipUploads(podcastScopeKey)
      .then(() => loadData(true))
      .catch((error) => {
        reportMobileActionFailure(error, {
          operation: "podcast.review_clips.sync_retry",
        });
        setWarning(
          "Clip sync wasn't completed. Your saved clips remain queued so you can try again.",
        );
      });
  }, [loadData, podcastScopeKey]);

  const modeCards = useMemo<ReviewModeCardData[]>(() => {
    const firstReadingItem = data.reading.items[0];

    return [
      {
        id: "sentence",
        title: "Sentence Review",
        eyebrow: "Active Recall",
        description:
          "Review due sentences with the existing recall flow, audio, context, and help actions unchanged.",
        emptyTitle: "Sentence queue is clear",
        emptyDescription:
          "There are no due sentence cards right now. Switch to another review mode if it has work ready.",
        dueCount: data.sentence.dueCount,
        startLabel: "Continue sentence review",
        fallbackLabel: "Open sentence review",
        icon: Brain,
        onStart: openSentenceReview,
      },
      {
        id: "reading",
        title: "Article Review",
        eyebrow: "Content Review",
        description:
          "Revisit due articles in the existing Reading experience and collect unclear words or phrases for this session.",
        emptyTitle: "Article queue is clear",
        emptyDescription:
          "No article review item is due. The next article will appear when its schedule is ready.",
        dueCount: data.reading.dueCount,
        startLabel: "Continue article review",
        fallbackLabel: "Stay in Article review",
        clearActionLabel: "Open library",
        icon: BookOpen,
        onStart: () => openReadingReview(firstReadingItem),
      },
      {
        id: "podcast",
        title: "Podcast Review",
        eyebrow: "Listening Review",
        description:
          "Replay short, immutable Clips from your intensive listening session, then answer whether you understand them now.",
        emptyTitle: "Podcast queue is clear",
        emptyDescription:
          data.podcast.pendingSyncCount > 0
            ? `${data.podcast.pendingSyncCount} Clips are waiting to sync.`
            : data.podcast.uploadFailedCount > 0
              ? `${data.podcast.uploadFailedCount} Clips need another sync attempt.`
              : "No Podcast Clips are ready. Finish an intensive listening session to create them.",
        dueCount: data.podcast.dueCount + data.podcast.newCount,
        countLabel: `${data.podcast.dueCount} due · ${data.podcast.newCount} new`,
        startLabel:
          data.podcast.dueCount > 0 ? "Review due Clips" : "Learn new Clips",
        fallbackLabel: "Stay in Podcast review",
        clearActionLabel: "Open podcasts",
        emptyStatusLabel:
          data.podcast.pendingSyncCount > 0
            ? "Waiting to sync"
            : data.podcast.uploadFailedCount > 0
              ? "Sync needed"
              : "Clear",
        pendingSyncCount: data.podcast.pendingSyncCount,
        uploadFailedCount: data.podcast.uploadFailedCount,
        icon: Headphones,
        onStart: openPodcastReview,
        onRetrySync:
          data.podcast.pendingSyncCount > 0 ||
          data.podcast.uploadFailedCount > 0
            ? retryPodcastClipSync
            : undefined,
      },
    ];
  }, [
    data,
    openPodcastReview,
    openReadingReview,
    openSentenceReview,
    retryPodcastClipSync,
  ]);

  const totalVisibleReviewState =
    modeCards.reduce((sum, mode) => sum + mode.dueCount, 0) +
    data.podcast.pendingSyncCount +
    data.podcast.uploadFailedCount;
  const activeMode = modeCards.find((mode) => mode.id === selectedMode) || null;
  const scrollBottomPadding = Math.max(insets.bottom + 112, 128);

  const handleSwipeRelease = useCallback(
    (releaseX: number, velocityX: number) => {
      if (!selectedMode) {
        resetPanelPosition();
        return;
      }

      const currentIndex = REVIEW_MODE_ORDER.indexOf(selectedMode);
      if (currentIndex < 0) {
        resetPanelPosition();
        return;
      }

      const nextIndex = releaseX < 0 ? currentIndex + 1 : currentIndex - 1;
      const nextMode = REVIEW_MODE_ORDER[nextIndex];
      if (!nextMode) {
        resetPanelPosition();
        return;
      }

      stripTranslateX.value = withSpring(
        -nextIndex * (panelWidth || 320),
        {
          ...REVIEW_MODE_SPRING,
          velocity: velocityX,
        },
        (finished) => {
          if (finished) {
            scheduleOnRN(commitSettledMode, nextMode);
          }
        },
      );
    },
    [
      commitSettledMode,
      panelWidth,
      resetPanelPosition,
      selectedMode,
      stripTranslateX,
    ],
  );

  const modePanGesture = useMemo(
    () =>
      Gesture.Pan()
        .activeOffsetX([
          -REVIEW_MODE_PAN_ACTIVATION,
          REVIEW_MODE_PAN_ACTIVATION,
        ])
        .failOffsetY([
          -REVIEW_MODE_PAN_VERTICAL_FAIL,
          REVIEW_MODE_PAN_VERTICAL_FAIL,
        ])
        .onUpdate((event) => {
          const width = panelWidth || 320;
          const currentIndex = selectedMode
            ? REVIEW_MODE_ORDER.indexOf(selectedMode)
            : 0;
          const baseX = -Math.max(0, currentIndex) * width;
          const isAtStart = currentIndex <= 0 && event.translationX > 0;
          const isAtEnd =
            currentIndex >= REVIEW_MODE_ORDER.length - 1 &&
            event.translationX < 0;
          const resistedTranslation =
            isAtStart || isAtEnd
              ? event.translationX * REVIEW_MODE_EDGE_RESISTANCE
              : event.translationX;
          stripTranslateX.value = baseX + resistedTranslation;
        })
        .onEnd((event) => {
          const shouldChange =
            Math.abs(event.translationX) >= REVIEW_MODE_SWIPE_THRESHOLD ||
            Math.abs(event.velocityX) >= REVIEW_MODE_SWIPE_VELOCITY;

          if (shouldChange) {
            scheduleOnRN(
              handleSwipeRelease,
              Math.abs(event.translationX) >= REVIEW_MODE_SWIPE_THRESHOLD
                ? event.translationX
                : event.velocityX,
              event.velocityX,
            );
            return;
          }

          const width = panelWidth || 320;
          const currentIndex = selectedMode
            ? REVIEW_MODE_ORDER.indexOf(selectedMode)
            : 0;
          stripTranslateX.value = withSpring(
            -Math.max(0, currentIndex) * width,
            REVIEW_MODE_SPRING,
          );
        }),
    [handleSwipeRelease, panelWidth, selectedMode, stripTranslateX],
  );

  const modeTransitionStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: stripTranslateX.value }],
  }));

  return (
    <SafeScreen>
      <ScrollView
        className="flex-1"
        contentContainerStyle={[
          themedReviewHubStyles.scrollContent,
          themedReviewHubStyles.contentMaxWidth,
          { paddingBottom: scrollBottomPadding },
        ]}
        showsVerticalScrollIndicator={false}
      >
        <ReviewModeNavigator
          modes={modeCards}
          activeMode={selectedMode}
          onSelect={selectModeWithMotion}
        />

        {error ? (
          <View
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            className="mt-4 rounded-3xl border border-border-default bg-surface-card p-4"
            style={nativeWindFallbacks.borderDefault}
          >
            <View className="flex-row gap-3">
              <AlertTriangle size={18} color={colors.status.warning} />
              <Text className="flex-1 text-sm text-text-secondary">
                {error}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              className="mt-3 self-start rounded-xl bg-action-primary-bg px-4 py-2"
              onPress={() => void loadData()}
            >
              <Text className="text-sm font-semibold text-text-inverse">
                Try again
              </Text>
            </Pressable>
          </View>
        ) : null}

        {warning ? (
          <View
            accessibilityLiveRegion="polite"
            accessibilityRole="alert"
            className="mt-4 rounded-3xl border border-border-default bg-surface-card p-4"
            style={nativeWindFallbacks.borderDefault}
          >
            <View className="flex-row gap-3">
              <AlertTriangle size={18} color={colors.status.warning} />
              <Text className="flex-1 text-sm text-text-secondary">
                {warning}
              </Text>
            </View>
            <Pressable
              accessibilityRole="button"
              className="mt-3 self-start rounded-xl border border-border-default px-4 py-2"
              onPress={() => void loadData(true)}
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-sm font-semibold text-text-primary">
                Try again
              </Text>
            </Pressable>
          </View>
        ) : null}

        {loading ? (
          <View className="items-center justify-center py-12">
            <ActivityIndicator size="large" color={colors.text.primary} />
            <Text className="text-text-muted text-xs uppercase tracking-widest mt-3">
              Loading queues
            </Text>
          </View>
        ) : !error && totalVisibleReviewState === 0 ? (
          <ReviewWorkspaceEmpty />
        ) : !error && activeMode ? (
          <GestureDetector gesture={modePanGesture}>
            <View
              testID="review-mode-pager"
              onLayout={(event) =>
                setPanelWidth(event.nativeEvent.layout.width)
              }
              style={themedReviewHubStyles.modePagerViewport}
            >
              <Animated.View
                style={[
                  themedReviewHubStyles.modePagerStrip,
                  modeTransitionStyle,
                ]}
              >
                {modeCards.map((mode) => (
                  <View
                    key={mode.id}
                    accessibilityElementsHidden={mode.id !== selectedMode}
                    importantForAccessibility={
                      mode.id === selectedMode ? "auto" : "no-hide-descendants"
                    }
                    pointerEvents={mode.id === selectedMode ? "auto" : "none"}
                    style={[
                      themedReviewHubStyles.modePagerPane,
                      panelWidth > 0 ? { width: panelWidth } : undefined,
                    ]}
                  >
                    <ReviewModeCard
                      mode={mode}
                      imageAuthToken={imageAuthToken}
                      sentenceItem={data.sentence.items[0]}
                      contentItem={
                        mode.id === "reading"
                          ? data.reading.items[0]
                          : mode.id === "podcast"
                            ? data.podcast.items[0]
                            : undefined
                      }
                    />
                  </View>
                ))}
              </Animated.View>
            </View>
          </GestureDetector>
        ) : null}
      </ScrollView>
    </SafeScreen>
  );
}

function ReviewModeNavigator({
  modes,
  activeMode,
  onSelect,
}: {
  modes: ReviewModeCardData[];
  activeMode: ReviewModeId | null;
  onSelect: (mode: ReviewModeId) => void;
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  const themedReviewHubStyles = useThemedStyles(reviewHubStyles);
  return (
    <View
      accessibilityRole="tablist"
      className="overflow-hidden rounded-[28px] border border-border-default bg-surface-card"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row">
        {modes.map((mode, index) => {
          const active = mode.id === activeMode;
          return (
            <Pressable
              key={mode.id}
              accessibilityRole="tab"
              accessibilityState={{ selected: active }}
              className="min-w-0 flex-1 flex-row items-center justify-center gap-2 px-2 py-4"
              style={
                index < modes.length - 1
                  ? themedReviewHubStyles.queueDivider
                  : undefined
              }
              onPress={() => onSelect(mode.id)}
            >
              <View
                className="h-7 w-7 items-center justify-center rounded-full border"
                style={[
                  nativeWindFallbacks.borderDefault,
                  active
                    ? themedReviewHubStyles.activeStep
                    : themedReviewHubStyles.inactiveStep,
                ]}
              >
                <Text
                  className={
                    active
                      ? "text-xs font-bold text-text-inverse"
                      : "text-xs font-bold text-text-secondary"
                  }
                >
                  {index + 1}
                </Text>
              </View>
              <View className="min-w-0">
                <Text
                  className="text-xs font-bold text-text-primary"
                  numberOfLines={1}
                >
                  {mode.id === "reading"
                    ? "Article"
                    : mode.title.replace(" Review", "")}
                </Text>
                <Text
                  className="mt-0.5 text-[11px] text-text-muted"
                  numberOfLines={1}
                >
                  {mode.countLabel || `${mode.dueCount} due`}
                </Text>
              </View>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function ReviewWorkspaceEmpty() {
  const { colors, nativeWindFallbacks } = useMobileTheme();
  return (
    <View className="mt-3 items-center gap-4 py-3">
      <ReviewCoverStage
        mode="sentence"
        title="No review items right now"
        subtitle="ALL CAUGHT UP"
        statusLabel="Clear"
      />
      <View className="w-full max-w-[560px] items-center">
        <View
          className="flex-row items-center self-center rounded-full border border-border-default bg-surface-card px-3 py-1.5"
          style={nativeWindFallbacks.borderDefault}
        >
          <CheckCircle2 size={14} color={colors.text.secondary} />
          <Text className="ml-2 text-[11px] font-bold uppercase tracking-widest text-text-muted">
            All caught up
          </Text>
        </View>
        <Text className="mt-4 text-center text-3xl font-bold tracking-tight text-text-primary">
          No review items right now
        </Text>
        <Text className="mt-3 text-center text-sm leading-6 text-text-secondary">
          You've finished everything currently due. New review items will appear
          here when their schedule is ready.
        </Text>
        <View
          className="mt-5 rounded-full border border-border-default bg-surface-card px-4 py-2"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-sm font-bold text-text-primary">
            Status: Clear
          </Text>
        </View>
      </View>
    </View>
  );
}

function ReviewCoverStage({
  mode,
  title,
  subtitle,
  captionLabel,
  imageAuthToken,
  imageUrl,
  statusLabel,
}: {
  mode: ReviewModeId;
  title: string;
  subtitle: string;
  captionLabel?: string;
  imageAuthToken?: string | null;
  imageUrl?: string;
  statusLabel: string;
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  const themedReviewHubStyles = useThemedStyles(reviewHubStyles);
  const imageSource = buildSourceCoverImageSource(imageUrl, imageAuthToken, {
    deferProtectedUntilToken: true,
  });
  const usesLoadedImageAspect = mode !== "podcast";
  const [loadedImageAspect, setLoadedImageAspect] = useState<{
    aspectRatio: number;
    imageUrl?: string;
  } | null>(null);
  const [captionExpanded, setCaptionExpanded] = useState(false);
  const imageAspectRatio =
    usesLoadedImageAspect &&
    loadedImageAspect &&
    loadedImageAspect.imageUrl === imageUrl
      ? loadedImageAspect.aspectRatio
      : null;

  const handleImageLoad = useCallback(
    (event: unknown) => {
      if (!usesLoadedImageAspect) return;
      const aspectRatio = imageLoadAspectRatio(event);
      if (aspectRatio === null) return;
      setLoadedImageAspect((current) =>
        current?.imageUrl === imageUrl && current.aspectRatio === aspectRatio
          ? current
          : { aspectRatio, imageUrl },
      );
    },
    [imageUrl, usesLoadedImageAspect],
  );

  const eyebrow =
    mode === "sentence"
      ? "Active Recall"
      : mode === "reading"
        ? "Content Review"
        : "Listening Review";

  return (
    <View
      testID={`review-cover-stage-${mode}`}
      accessibilityLabel="Cover first review item"
      className="relative items-center justify-center"
      style={[
        themedReviewHubStyles.coverStage,
        imageAspectRatio ? { aspectRatio: imageAspectRatio } : undefined,
      ]}
    >
      <View
        testID={`review-cover-visual-frame-${mode}`}
        style={[
          themedReviewHubStyles.coverVisualFrame,
          themedReviewHubStyles.coverVisualFill,
        ]}
      >
        {imageSource ? (
          <Image
            source={imageSource}
            style={themedReviewHubStyles.coverImage}
            contentFit={mode === "podcast" ? "cover" : "contain"}
            onLoad={handleImageLoad}
          />
        ) : (
          <View className="absolute inset-0 items-center justify-center bg-surface-canvas px-8">
            <Text
              className="text-center font-serif text-2xl font-bold leading-8 text-text-primary"
              numberOfLines={4}
            >
              {title}
            </Text>
            <Text
              className="mt-3 text-center text-[10px] font-bold uppercase tracking-widest text-text-secondary"
              numberOfLines={2}
            >
              {subtitle}
            </Text>
          </View>
        )}
        <View
          className="absolute inset-0"
          style={themedReviewHubStyles.coverOverlay}
        />
        <View className="absolute left-3 right-3 top-3 flex-row items-center justify-between gap-2">
          <View
            testID={`review-cover-eyebrow-${mode}`}
            className="rounded-full border border-border-default bg-surface-card px-2.5 py-1"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text
              testID={`review-cover-eyebrow-text-${mode}`}
              className={reviewCoverBadgeTextClass}
            >
              {eyebrow}
            </Text>
          </View>
          <View
            testID={`review-cover-status-${mode}`}
            className="rounded-full border border-border-default bg-surface-card px-2.5 py-1"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text
              testID={`review-cover-status-text-${mode}`}
              className={reviewCoverBadgeTextClass}
            >
              {statusLabel}
            </Text>
          </View>
        </View>
        {captionLabel ? (
          <View className="absolute bottom-4 left-4 right-4 flex-row items-end justify-end gap-3">
            <Pressable
              testID={`review-cover-caption-${mode}`}
              accessibilityRole="button"
              accessibilityLabel={captionLabel}
              className="max-w-[170px] rounded-full border border-border-default bg-surface-card px-2.5 py-1"
              style={[
                nativeWindFallbacks.borderDefault,
                { maxWidth: captionExpanded ? 188 : 170 },
              ]}
              onPress={() => setCaptionExpanded((expanded) => !expanded)}
            >
              <Text
                testID={`review-cover-caption-text-${mode}`}
                className="text-xs font-semibold leading-5 text-text-primary"
                numberOfLines={1}
              >
                {captionLabel}
              </Text>
            </Pressable>
          </View>
        ) : null}
      </View>
    </View>
  );
}

export function ReviewModeCard({
  mode,
  imageAuthToken,
  sentenceItem,
  contentItem,
}: {
  mode: ReviewModeCardData;
  imageAuthToken?: string | null;
  sentenceItem?: SentencePreviewItem;
  contentItem?: ReviewHubMediaItem;
}) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const themedReviewHubStyles = useThemedStyles(reviewHubStyles);
  const Icon = mode.icon;
  const hasDue = mode.dueCount > 0;
  const sentenceImageUrl =
    mode.id === "sentence" ? sentenceCoverUrl(sentenceItem) : undefined;
  const imageUrl =
    mode.id === "sentence" ? sentenceImageUrl : contentCoverUrl(contentItem);
  const sourceTitle = metadataString(contentItem, "source_title");
  const sideTitle = hasDue
    ? mode.id === "sentence"
      ? mode.title
      : contentItem?.title || mode.title
    : mode.emptyTitle;
  const coverTitle =
    hasDue && mode.id === "sentence"
      ? sentenceImageUrl
        ? sentenceItem?.source_title || mode.title
        : sentencePreviewTitle(sentenceItem)
      : sideTitle;
  const subtitle =
    mode.id === "sentence" && sentenceImageUrl
      ? sentenceItem?.chapter_title ||
        sentenceItem?.source_title ||
        `${mode.dueCount} due`
      : sourceTitle ||
        contentItem?.subtitle ||
        (hasDue
          ? `${mode.title} · ${mode.dueCount} due`
          : `${mode.title} · Clear`);
  const coverCaption =
    mode.id === "sentence"
      ? subtitle
      : sourceTitle ||
        (mode.id === "podcast"
          ? contentItem?.subtitle || undefined
          : undefined);
  const description = hasDue ? mode.description : mode.emptyDescription;
  const buttonLabel = hasDue
    ? mode.startLabel
    : mode.clearActionLabel || mode.fallbackLabel;
  const statusLabel = hasDue
    ? mode.countLabel || `${mode.dueCount} due`
    : mode.emptyStatusLabel || "Clear";

  return (
    <View
      testID={`review-mode-card-${mode.id}`}
      className="items-center gap-4 py-3"
    >
      <ReviewCoverStage
        mode={mode.id}
        title={coverTitle}
        subtitle={subtitle}
        captionLabel={coverCaption}
        imageAuthToken={imageAuthToken}
        imageUrl={imageUrl}
        statusLabel={statusLabel}
      />
      <View className="w-full max-w-[560px] items-center">
        {!hasDue ? (
          <View
            className="flex-row items-center rounded-full border border-border-default bg-surface-card px-3 py-1.5"
            style={nativeWindFallbacks.borderDefault}
          >
            <Icon size={14} color={colors.text.secondary} />
            <Text className="ml-2 text-[11px] font-bold uppercase tracking-widest text-text-muted">
              {mode.emptyStatusLabel || "Nothing due for this mode"}
            </Text>
          </View>
        ) : null}
        <Text
          className={
            hasDue
              ? "text-center text-3xl font-bold tracking-tight text-text-primary"
              : "mt-4 text-center text-3xl font-bold tracking-tight text-text-primary"
          }
        >
          {sideTitle}
        </Text>
        <Text className="mt-3 text-center text-sm leading-6 text-text-secondary">
          {description}
        </Text>
        {hasDue &&
        mode.id === "podcast" &&
        ((mode.pendingSyncCount || 0) > 0 ||
          (mode.uploadFailedCount || 0) > 0) ? (
          <View
            className="mt-3 flex-row items-center gap-3 rounded-full border border-border-default bg-surface-card px-3 py-2"
            style={nativeWindFallbacks.borderDefault}
          >
            {(mode.pendingSyncCount || 0) > 0 ? (
              <View className="flex-row items-center">
                <ActivityIndicator size="small" color={colors.text.muted} />
                <Text className="ml-1.5 text-xs text-text-muted">
                  {mode.pendingSyncCount} pending sync
                </Text>
              </View>
            ) : null}
            {(mode.uploadFailedCount || 0) > 0 ? (
              <View className="flex-row items-center">
                <AlertTriangle size={14} color={colors.status.warning} />
                <Text className="ml-1.5 text-xs text-text-secondary">
                  {mode.uploadFailedCount} need sync
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="Retry Clip sync"
                  className="ml-1 h-8 w-8 items-center justify-center rounded-full"
                  onPress={mode.onRetrySync}
                >
                  <RotateCcw size={15} color={colors.text.secondary} />
                </Pressable>
              </View>
            ) : null}
          </View>
        ) : null}
        {!hasDue && mode.onRetrySync ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="Retry Clip sync"
            className="mt-4 h-12 w-12 items-center justify-center rounded-full border border-border-default bg-surface-card"
            style={nativeWindFallbacks.borderDefault}
            onPress={mode.onRetrySync}
          >
            <RotateCcw size={18} color={colors.text.secondary} />
          </Pressable>
        ) : !hasDue && mode.id === "podcast" ? null : (
          <Pressable
            className="mt-4 flex-row items-center rounded-full bg-text-primary px-5 py-3"
            onPress={mode.onStart}
          >
            <Text className="text-sm font-bold text-text-inverse">
              {buttonLabel}
            </Text>
            <ArrowRight
              size={15}
              color={colors.text.inverse}
              style={themedReviewHubStyles.buttonIcon}
            />
          </Pressable>
        )}
      </View>
    </View>
  );
}

const reviewHubStyles = createThemedStyles(({ colors }) => ({
  buttonIcon: {
    marginLeft: 6,
  },
  coverStage: {
    aspectRatio: DEFAULT_REVIEW_COVER_ASPECT_RATIO,
    width: REVIEW_COVER_WIDTH,
  },
  coverVisualFrame: {
    backgroundColor: colors.surface.inverse,
    borderColor: colors.border.default,
    borderRadius: 24,
    borderWidth: 1,
    overflow: "hidden",
  },
  coverVisualFill: {
    ...StyleSheet.absoluteFill,
  },
  coverImage: {
    ...StyleSheet.absoluteFill,
    height: "100%",
    width: "100%",
  },
  coverOverlay: {
    backgroundColor: rgbaToken(colors.surface.inverseRgb, 0.18),
  },
  queueDivider: {
    borderRightColor: colors.border.default,
    borderRightWidth: StyleSheet.hairlineWidth,
  },
  activeStep: {
    backgroundColor: colors.text.primary,
    borderColor: colors.text.primary,
  },
  inactiveStep: {
    backgroundColor: colors.surface.canvas,
  },
  modePagerPane: {
    flexShrink: 0,
    width: "100%",
  },
  modePagerStrip: {
    flexDirection: "row",
  },
  modePagerViewport: {
    marginTop: 40,
    overflow: "hidden",
    width: "100%",
  },
  scrollContent: {
    padding: 16,
  },
  contentMaxWidth: {
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
  },
}));
