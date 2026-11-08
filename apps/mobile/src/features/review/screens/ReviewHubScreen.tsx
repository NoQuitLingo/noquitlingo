import { authFetch, authService } from "@lumoralingo/api";
import { useReviewHubReadModel } from "@lumoralingo/shared";
import { CacheReadError } from "@lumoralingo/shared/client-cache";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useSettingsStore } from "@lumoralingo/store";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { CachedCoverImage as Image } from "../../../components/CachedCoverImage";
import {
  AlertTriangle,
  BookOpen,
  Brain,
  CheckCircle2,
  Headphones,
  RotateCcw,
} from "lucide-react-native";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Animated, {
  useAnimatedScrollHandler,
  useDerivedValue,
  useSharedValue,
  type SharedValue,
} from "react-native-reanimated";
import { useReviewModePager } from "../useReviewModePager";
import {
  MobileTopTabButton,
  MobileTopTabIndicator,
} from "../../../components/ui/MobileTopTabPager";
import { ForwardArrowIcon } from "../../../components/ui/DirectionalIcons";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MobileTabScreen } from "../../../navigation/MobileTabScreen";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../../components/ui/nativeNotice";
import { useManualRefresh } from "../../../hooks/useManualRefresh";
import { useActiveMobilePersistenceScopeKey } from "../../../lib/useActiveMobilePersistenceScopeKey";
import { mobileRoutes } from "../../../navigation/routes";
import { rgbaToken } from "../../../styles/tokens";
import { trackScreenView } from "../../../utils/analyticsTracker";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import { resolveSourceLargeCoverUrl } from "../../sources/sourceCoverUrl";
import { flushPendingPodcastClipUploads } from "../../podcast/podcastClipUploadQueue";
import {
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
  sentence_text?: string;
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

export function ReviewHubFeedbackNotice({
  message,
  tone,
  onRetry,
}: {
  message: MessageDescriptor;
  tone: "error" | "warning";
  onRetry: () => void;
}) {
  const { formatMessage, t } = useI18n();
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const isError = tone === "error";
  return (
    <View
      accessibilityLiveRegion="polite"
      className="mt-4 rounded-3xl border border-border-default bg-surface-card p-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <View className="flex-row gap-3">
        <AlertTriangle size={18} color={colors.status.warning} />
        <Text
          accessibilityRole="alert"
          className="flex-1 text-sm text-text-secondary"
        >
          {formatMessage(message)}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        className={
          isError
            ? "mt-3 self-start rounded-xl bg-action-primary-bg px-4 py-2"
            : "mt-3 self-start rounded-xl border border-border-default px-4 py-2"
        }
        onPress={onRetry}
        style={isError ? undefined : nativeWindFallbacks.borderDefault}
      >
        <Text
          className={
            isError
              ? "text-sm font-semibold text-text-inverse"
              : "text-sm font-semibold text-text-primary"
          }
        >
          {t("learning:reviewHub.retry")}
        </Text>
      </Pressable>
    </View>
  );
}

export function ReviewHubLoadingState({
  inPager = false,
}: {
  inPager?: boolean;
}) {
  const { t } = useI18n();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(reviewHubStyles);
  return (
    <View
      testID="review-hub-loading"
      accessibilityRole="progressbar"
      accessibilityLabel={t("learning:reviewHub.loadingShort")}
      style={[styles.loadingCard, inPager ? null : styles.modePagerViewport]}
    >
      <View
        testID="review-loading-cover"
        style={[styles.coverStage, styles.loadingCover]}
      >
        <ActivityIndicator size="large" color={colors.text.primary} />
      </View>
      <Text className="mt-4 text-xs uppercase tracking-widest text-text-muted">
        {t("learning:reviewHub.loadingShort")}
      </Text>
    </View>
  );
}

export type ReviewModeCardData = {
  id: ReviewModeId;
  title: string;
  shortTitle: string;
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
  starting?: boolean;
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

const REVIEW_COVER_ASPECT_RATIO = 2 / 3;
const REVIEW_COVER_WIDTH = 220;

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

const sentencePreviewTitle = (
  item: SentencePreviewItem | null | undefined,
  fallback: string,
) => {
  const text = item?.sentence_text?.trim();
  return text || fallback;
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
  const { direction, formatMessage, formatter, t, locale } = useI18n();
  const themedReviewHubStyles = useThemedStyles(reviewHubStyles);
  const router = useRouter();
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const insets = useSafeAreaInsets();
  const podcastScopeKey = useActiveMobilePersistenceScopeKey();
  const lastReviewMode = useSettingsStore((state) => state.lastReviewMode);
  const setLastReviewMode = useSettingsStore(
    (state) => state.setLastReviewMode,
  );
  const [focused, setFocused] = useState(true);
  const focusedRef = useRef(true);
  const { data: preview, actions: reviewActions } = useReviewHubReadModel({
    cache: getMobileClientCache(),
    request: authFetch,
    locale,
    active: focused,
  });
  const data = useMemo<ReviewHubData>(
    () => ({
      sentence: preview.sentence ?? EMPTY_DATA.sentence,
      reading: preview.reading ?? EMPTY_DATA.reading,
      podcast: preview.podcast
        ? {
            ...preview.podcast,
            pendingSyncCount: preview.sync?.pendingSyncCount ?? 0,
            uploadFailedCount: preview.sync?.uploadFailedCount ?? 0,
          }
        : EMPTY_DATA.podcast,
    }),
    [preview.sentence, preview.reading, preview.podcast, preview.sync],
  );
  const loading = preview.loading;
  const ready = {
    sentence: Boolean(preview.sentence),
    reading: Boolean(preview.reading),
    podcast: Boolean(
      preview.podcast &&
      (preview.podcast.dueCount > 0 ||
        preview.podcast.newCount > 0 ||
        preview.sync),
    ),
  };
  const error =
    !preview.hasData && !loading && preview.error
      ? describeMessage("learning:reviewHub.mobileUnavailableMessage")
      : null;
  const loadData = reviewActions.retry;
  const manualRefresh = useManualRefresh(
    loadData,
    `${preview.scope}:${focused}`,
    () => {
      if (focusedRef.current)
        showRefreshNotice(
          describeMessage(
            preview.hasData
              ? "learning:reviewHub.podcast.partialWarning"
              : "learning:reviewHub.mobileUnavailableMessage",
          ),
        );
    },
  );
  const resolveLaunch = reviewActions.resolveLaunch;
  const launchRef = useRef<AbortController | null>(null);
  const [starting, setStarting] = useState<ReviewModeId | null>(null);
  useEffect(() => {
    setStarting(null);
    return () => {
      launchRef.current?.abort();
      launchRef.current = null;
    };
  }, [preview.scope]);
  useEffect(() => {
    if (preview.error)
      reportMobileActionFailure(preview.error, {
        operation: "review_hub.queues.load",
        severity: "warning",
      });
  }, [preview.error]);
  const [panelWidth, setPanelWidth] = useState(0);
  const {
    selectedMode,
    selectMode: selectModeWithMotion,
    gesture: modePanGesture,
    animatedStyle: modeTransitionStyle,
    position: modePosition,
  } = useReviewModePager(panelWidth, direction === "rtl");
  useEffect(() => {
    setStarting(null);
    return () => {
      launchRef.current?.abort();
      launchRef.current = null;
    };
  }, [selectedMode]);
  const appliedUrlModeRef = useRef<ReviewModeId | null>(null);

  const urlMode = normalizeReviewTab(tab);

  useEffect(() => {
    trackScreenView("review_hub");
  }, []);

  const initialFocus = useRef(true);
  useFocusEffect(
    useCallback(() => {
      focusedRef.current = true;
      setFocused(true);
      if (initialFocus.current) initialFocus.current = false;
      else void loadData();
      if (podcastScopeKey) {
        void flushPendingPodcastClipUploads(podcastScopeKey).catch(
          (failure) => {
            reportMobileActionFailure(failure, {
              operation: "podcast.review_clips.sync",
              severity: "warning",
            });
          },
        );
      }
      return () => {
        focusedRef.current = false;
        setFocused(false);
        launchRef.current?.abort();
      };
    }, [loadData, podcastScopeKey]),
  );

  // Active mode priority: URL tab, then the current selection, then the
  // recently used mode, then the first mode with due content. URL tabs are
  // applied when they first arrive; manual mode changes should not be pulled
  // back by the same stale query param after lastReviewMode updates.
  useEffect(() => {
    if (urlMode && appliedUrlModeRef.current !== urlMode) {
      appliedUrlModeRef.current = urlMode;
      selectModeWithMotion(urlMode, false);
    } else if (!selectedMode) {
      selectModeWithMotion(
        selectReviewMode(toDueCounts(data), null, lastReviewMode),
        false,
      );
    }
  }, [urlMode, data, lastReviewMode, selectedMode, selectModeWithMotion]);

  // Remember the active mode so re-entering the hub restores it.
  useEffect(() => {
    if (selectedMode) {
      setLastReviewMode(selectedMode);
    }
  }, [selectedMode, setLastReviewMode]);

  const openSentenceReview = useCallback(() => {
    router.push(mobileRoutes.reviewQueue() as never);
  }, [router]);

  const startFromLiveQueue = useCallback(
    async (mode: "reading" | "podcast") => {
      if (launchRef.current) return;
      const controller = new AbortController();
      launchRef.current = controller;
      setStarting(mode);
      try {
        const launch = await resolveLaunch(mode, controller.signal);
        if (controller.signal.aborted) return;
        if (launch.kind === "reading") {
          const query = new URLSearchParams({
            review_item_id: String(launch.itemId),
            review_mode: "content_review",
          });
          router.push(
            `/reading/${encodeURIComponent(launch.unitSourceId)}?${query}` as never,
          );
        } else if (launch.kind === "podcast")
          router.push(mobileRoutes.podcastClipReview(launch.queue) as never);
        else void loadData();
      } catch (failure) {
        if (
          !controller.signal.aborted &&
          !(failure instanceof CacheReadError && failure.code === "obsolete")
        ) {
          reportMobileActionFailure(failure, {
            operation: "review_hub.start",
            severity: "warning",
          });
          showNativeNotice({
            message: describeMessage(
              "learning:reviewHub.mobileUnavailableMessage",
            ),
            tone: "info",
            dedupeKey: "review-hub-start-failed",
          });
        }
      } finally {
        if (launchRef.current === controller) {
          launchRef.current = null;
          if (!controller.signal.aborted) setStarting(null);
        }
      }
    },
    [resolveLaunch, loadData, router],
  );

  const openReadingReview = useCallback(() => {
    // A count-only preview can advertise due work without carrying its material.
    // Only the live queue selects a session; missing cover metadata is not a
    // command to send Continue back to the ordinary chapter list.
    if (data.reading.dueCount > 0) void startFromLiveQueue("reading");
    else router.push(mobileRoutes.readingIndex() as never);
  }, [data.reading.dueCount, router, startFromLiveQueue]);

  const openPodcastReview = useCallback(() => {
    void startFromLiveQueue("podcast");
  }, [startFromLiveQueue]);

  const retryPodcastClipSync = useCallback(() => {
    if (!podcastScopeKey) return;
    const isCurrent = authService.captureRuntimeGuard();
    const cache = getMobileClientCache();
    const admission = cache.getAdmission();
    void flushPendingPodcastClipUploads(podcastScopeKey)
      .then(() => {
        if (
          isCurrent() &&
          cache.getAdmission() === admission &&
          focusedRef.current
        )
          return loadData();
      })
      .catch((error) => {
        reportMobileActionFailure(error, {
          operation: "podcast.review_clips.sync_retry",
        });
        if (
          isCurrent() &&
          cache.getAdmission() === admission &&
          focusedRef.current
        )
          showNativeNotice({
            message: describeMessage("learning:reviewHub.podcast.syncFailed"),
            tone: "info",
            dedupeKey: "review-hub-sync-failed",
          });
      });
  }, [loadData, podcastScopeKey]);

  const modeCards = useMemo<ReviewModeCardData[]>(() => {
    const cards: ReviewModeCardData[] = [
      {
        id: "sentence",
        title: t("learning:reviewHub.modes.sentence.title"),
        shortTitle: t("learning:reviewHub.modes.sentence.short"),
        eyebrow: t("learning:reviewHub.modes.sentence.eyebrow"),
        description: t("learning:reviewHub.modes.sentence.description"),
        emptyTitle: t("learning:reviewHub.modes.sentence.emptyTitle"),
        emptyDescription: t(
          "learning:reviewHub.modes.sentence.emptyDescription",
        ),
        dueCount: data.sentence.dueCount,
        startLabel: t("learning:reviewHub.modes.sentence.start"),
        fallbackLabel: t("learning:reviewHub.modes.sentence.fallback"),
        icon: Brain,
        onStart: openSentenceReview,
      },
      {
        id: "reading",
        title: t("learning:reviewHub.modes.reading.title"),
        shortTitle: t("learning:reviewHub.modes.reading.short"),
        eyebrow: t("learning:reviewHub.modes.reading.eyebrow"),
        description: t("learning:reviewHub.modes.reading.description"),
        emptyTitle: t("learning:reviewHub.modes.reading.emptyTitle"),
        emptyDescription: t(
          "learning:reviewHub.modes.reading.emptyDescription",
        ),
        dueCount: data.reading.dueCount,
        startLabel: t("learning:reviewHub.modes.reading.start"),
        fallbackLabel: t("learning:reviewHub.modes.reading.fallback"),
        clearActionLabel: t("learning:reviewHub.openLibrary"),
        icon: BookOpen,
        onStart: openReadingReview,
        starting: starting === "reading",
      },
      {
        id: "podcast",
        title: t("learning:reviewHub.modes.podcast.title"),
        shortTitle: t("learning:reviewHub.modes.podcast.short"),
        eyebrow: t("learning:reviewHub.modes.podcast.eyebrow"),
        description: t("learning:reviewHub.modes.podcast.mobileDescription"),
        emptyTitle: t("learning:reviewHub.modes.podcast.emptyTitle"),
        emptyDescription:
          data.podcast.pendingSyncCount > 0
            ? t("learning:reviewHub.podcast.waitingToSync", {
                count: data.podcast.pendingSyncCount,
                formattedCount: formatter.formatNumber(
                  data.podcast.pendingSyncCount,
                ),
              })
            : data.podcast.uploadFailedCount > 0
              ? t("learning:reviewHub.podcast.needsSync", {
                  count: data.podcast.uploadFailedCount,
                  formattedCount: formatter.formatNumber(
                    data.podcast.uploadFailedCount,
                  ),
                })
              : t("learning:reviewHub.modes.podcast.mobileEmptyDescription"),
        dueCount: data.podcast.dueCount + data.podcast.newCount,
        countLabel: t("learning:reviewHub.dueNew", {
          due: formatter.formatNumber(data.podcast.dueCount),
          newCount: formatter.formatNumber(data.podcast.newCount),
        }),
        startLabel: t(
          data.podcast.dueCount > 0
            ? "learning:reviewHub.podcast.reviewDue"
            : "learning:reviewHub.podcast.learnNew",
        ),
        fallbackLabel: t("learning:reviewHub.modes.podcast.fallback"),
        clearActionLabel: t("learning:reviewHub.openPodcasts"),
        emptyStatusLabel:
          data.podcast.pendingSyncCount > 0
            ? t("learning:reviewHub.podcast.waiting")
            : data.podcast.uploadFailedCount > 0
              ? t("learning:reviewHub.podcast.syncNeeded")
              : t("learning:reviewHub.clear"),
        pendingSyncCount: data.podcast.pendingSyncCount,
        uploadFailedCount: data.podcast.uploadFailedCount,
        icon: Headphones,
        onStart: openPodcastReview,
        starting: starting === "podcast",
        onRetrySync:
          data.podcast.pendingSyncCount > 0 ||
          data.podcast.uploadFailedCount > 0
            ? retryPodcastClipSync
            : undefined,
      },
    ];
    return cards.map((card) =>
      ready[card.id] ? card : { ...card, countLabel: "—" },
    );
  }, [
    data,
    formatter,
    openPodcastReview,
    openReadingReview,
    openSentenceReview,
    retryPodcastClipSync,
    starting,
    ready.sentence,
    ready.reading,
    ready.podcast,
    t,
  ]);

  const totalVisibleReviewState =
    modeCards.reduce((sum, mode) => sum + mode.dueCount, 0) +
    data.podcast.pendingSyncCount +
    data.podcast.uploadFailedCount;
  const activeMode = modeCards.find((mode) => mode.id === selectedMode) || null;
  const scrollBottomPadding = Math.max(insets.bottom + 112, 128);

  return (
    <MobileTabScreen testID="review-hub-screen">
      <ReviewModeNavigator
        modes={modeCards}
        activeMode={selectedMode}
        position={modePosition}
        onSelect={selectModeWithMotion}
      />
      <ScrollView
        testID="review-hub-scroll"
        className="flex-1"
        refreshControl={
          <RefreshControl
            refreshing={manualRefresh.refreshing}
            onRefresh={() => void manualRefresh.refresh()}
          />
        }
        contentContainerStyle={[
          themedReviewHubStyles.scrollContent,
          themedReviewHubStyles.contentMaxWidth,
          { paddingBottom: scrollBottomPadding },
        ]}
        showsVerticalScrollIndicator={false}
      >
        {error ? (
          <ReviewHubFeedbackNotice
            message={error}
            tone="error"
            onRetry={() => void manualRefresh.refresh()}
          />
        ) : null}

        {loading ? (
          <ReviewHubLoadingState />
        ) : !error && totalVisibleReviewState === 0 && preview.complete ? (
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
                testID="review-mode-strip"
                collapsable={false}
                style={[
                  themedReviewHubStyles.modePagerStrip,
                  panelWidth > 0
                    ? { width: panelWidth * modeCards.length }
                    : undefined,
                  modeTransitionStyle,
                ]}
              >
                {modeCards.map((mode) => (
                  <View
                    key={mode.id}
                    testID={`review-mode-pane-${mode.id}`}
                    collapsable={false}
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
                    {ready[mode.id] ? (
                      <ReviewModeCard
                        mode={mode}
                        sentenceItem={data.sentence.items[0]}
                        contentItem={
                          mode.id === "reading"
                            ? data.reading.items[0]
                            : mode.id === "podcast"
                              ? data.podcast.items[0]
                              : undefined
                        }
                      />
                    ) : preview.errors[mode.id] ? (
                      <ReviewHubFeedbackNotice
                        message={describeMessage(
                          "learning:reviewHub.mobileUnavailableMessage",
                        )}
                        tone="error"
                        onRetry={() => void manualRefresh.refresh()}
                      />
                    ) : (
                      <ReviewHubLoadingState inPager />
                    )}
                  </View>
                ))}
              </Animated.View>
            </View>
          </GestureDetector>
        ) : !error && !preview.complete ? (
          // All-zero saved queues deliberately select no mode. An unavailable
          // live inventory must show feedback, not a blank hub or false clear.
          preview.error ? (
            <ReviewHubFeedbackNotice
              message={describeMessage(
                "learning:reviewHub.podcast.partialWarning",
              )}
              tone="warning"
              onRetry={() => void manualRefresh.refresh()}
            />
          ) : (
            <ReviewHubLoadingState />
          )
        ) : null}
      </ScrollView>
    </MobileTabScreen>
  );
}

function ReviewModeNavigator({
  modes,
  activeMode,
  position,
  onSelect,
}: {
  modes: ReviewModeCardData[];
  activeMode: ReviewModeId | null;
  position: SharedValue<number>;
  onSelect: (mode: ReviewModeId) => void;
}) {
  const { colors } = useMobileTheme();
  const { direction, formatter, t } = useI18n();
  const styles = useThemedStyles(reviewHubStyles);
  const rtl = direction === "rtl";
  const count = modes.length;
  const physicalModes = rtl ? [...modes].reverse() : modes;
  const physicalPosition = useDerivedValue(() =>
    rtl ? count - 1 - position.value : position.value,
  );
  const scrollOffset = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((event) => {
    scrollOffset.value = event.contentOffset.x;
  });
  const [tabLayouts, setTabLayouts] = useState<
    Record<string, { x: number; width: number }>
  >({});
  const layouts = physicalModes.map((mode) => tabLayouts[mode.id]);
  return (
    <View accessibilityRole="tablist" style={styles.modeTabBar}>
      <Animated.ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.modeTabScroll}
        contentContainerStyle={styles.modeTabStrip}
        onScroll={onScroll}
        scrollEventThrottle={16}
        testID="review-tab-strip"
      >
        {physicalModes.map((mode, index) => (
          <MobileTopTabButton
            key={mode.id}
            tab={{
              key: mode.id,
              label: mode.shortTitle,
              Icon: mode.icon,
              accessibilityHint:
                mode.countLabel ||
                t("learning:reviewHub.due", {
                  count: mode.dueCount,
                  formattedCount: formatter.formatNumber(mode.dueCount),
                }),
            }}
            index={index}
            position={activeMode ? physicalPosition : undefined}
            selected={mode.id === activeMode}
            rtl={rtl}
            testIDPrefix="review"
            onPress={() => onSelect(mode.id)}
            onLayout={({ nativeEvent: { layout } }) =>
              setTabLayouts((previous) => {
                const old = previous[mode.id];
                return old?.x === layout.x && old.width === layout.width
                  ? previous
                  : {
                      ...previous,
                      [mode.id]: { x: layout.x, width: layout.width },
                    };
              })
            }
          />
        ))}
      </Animated.ScrollView>
      {activeMode && layouts.every(Boolean) ? (
        <MobileTopTabIndicator
          layouts={layouts}
          position={physicalPosition}
          scrollOffset={scrollOffset}
          color={colors.action.primaryBg}
          testID="review-tab-indicator"
        />
      ) : null}
    </View>
  );
}

export function ReviewWorkspaceEmpty() {
  const { colors, nativeWindFallbacks } = useMobileTheme();
  const { t } = useI18n();
  return (
    <View className="mt-3 items-center gap-4 py-3">
      <ReviewCoverStage
        mode="sentence"
        title={t("learning:reviewHub.noItems")}
        subtitle={t("learning:reviewHub.allCaughtUp")}
        statusLabel={t("learning:reviewHub.clear")}
      />
      <View className="w-full max-w-[560px] items-center">
        <View
          className="flex-row items-center self-center rounded-full border border-border-default bg-surface-card px-3 py-1.5"
          style={nativeWindFallbacks.borderDefault}
        >
          <CheckCircle2 size={14} color={colors.text.secondary} />
          <Text className="ml-2 text-[11px] font-bold uppercase tracking-widest text-text-muted">
            {t("learning:reviewHub.allCaughtUp")}
          </Text>
        </View>
        <Text className="mt-4 text-center text-3xl font-bold tracking-tight text-text-primary">
          {t("learning:reviewHub.noItems")}
        </Text>
        <Text className="mt-3 text-center text-sm leading-6 text-text-secondary">
          {t("learning:reviewHub.allDoneDescription")}
        </Text>
        <View
          className="mt-5 rounded-full border border-border-default bg-surface-card px-4 py-2"
          style={nativeWindFallbacks.borderDefault}
        >
          <Text className="text-sm font-bold text-text-primary">
            {t("learning:reviewHub.statusClear")}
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
  imageUrl,
  statusLabel,
}: {
  mode: ReviewModeId;
  title: string;
  subtitle: string;
  captionLabel?: string;
  imageUrl?: string;
  statusLabel: string;
}) {
  const { nativeWindFallbacks } = useMobileTheme();
  const { t } = useI18n();
  const themedReviewHubStyles = useThemedStyles(reviewHubStyles);
  // The scoped media cache admits saved files independently of online token
  // refresh and authenticates its own network requests. Do not hide that owner
  // behind a second token-readiness gate or include tokens in its source identity.
  const imageSource = imageUrl ? { uri: imageUrl } : undefined;
  // Decode changes only the image inside the reserved frame, never the card's
  // height. Contain preserves book artwork without moving the actions below it.
  const [captionExpanded, setCaptionExpanded] = useState(false);

  const eyebrow = t(
    mode === "sentence"
      ? "learning:reviewHub.modes.sentence.eyebrow"
      : mode === "reading"
        ? "learning:reviewHub.modes.reading.eyebrow"
        : "learning:reviewHub.modes.podcast.eyebrow",
  );

  return (
    <View
      testID={`review-cover-stage-${mode}`}
      accessibilityLabel={t("learning:reviewHub.coverA11y")}
      className="relative items-center justify-center"
      style={themedReviewHubStyles.coverStage}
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

export const ReviewModeCard = memo(function ReviewModeCard({
  mode,
  sentenceItem,
  contentItem,
}: {
  mode: ReviewModeCardData;
  sentenceItem?: SentencePreviewItem;
  contentItem?: ReviewHubMediaItem;
}) {
  const { nativeWindFallbacks, colors } = useMobileTheme();
  const { formatter, t } = useI18n();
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
        : sentencePreviewTitle(sentenceItem, mode.title)
      : sideTitle;
  const subtitle =
    mode.id === "sentence" && sentenceImageUrl
      ? sentenceItem?.chapter_title ||
        sentenceItem?.source_title ||
        t("learning:reviewHub.due", {
          count: mode.dueCount,
          formattedCount: formatter.formatNumber(mode.dueCount),
        })
      : sourceTitle ||
        contentItem?.subtitle ||
        (hasDue
          ? t("learning:reviewHub.modeSubtitle", {
              title: mode.title,
              due: formatter.formatNumber(mode.dueCount),
            })
          : t("learning:reviewHub.modeSubtitleClear", { title: mode.title }));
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
    ? mode.countLabel ||
      t("learning:reviewHub.due", {
        count: mode.dueCount,
        formattedCount: formatter.formatNumber(mode.dueCount),
      })
    : mode.emptyStatusLabel || t("learning:reviewHub.clear");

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
              {mode.emptyStatusLabel || t("learning:reviewHub.nothingDue")}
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
                  {t("learning:reviewHub.podcast.pendingSync", {
                    count: mode.pendingSyncCount || 0,
                    formattedCount: formatter.formatNumber(
                      mode.pendingSyncCount || 0,
                    ),
                  })}
                </Text>
              </View>
            ) : null}
            {(mode.uploadFailedCount || 0) > 0 ? (
              <View className="flex-row items-center">
                <AlertTriangle size={14} color={colors.status.warning} />
                <Text className="ml-1.5 text-xs text-text-secondary">
                  {t("learning:reviewHub.podcast.needSync", {
                    count: mode.uploadFailedCount || 0,
                    formattedCount: formatter.formatNumber(
                      mode.uploadFailedCount || 0,
                    ),
                  })}
                </Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("learning:reviewHub.podcast.retrySync")}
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
            accessibilityLabel={t("learning:reviewHub.podcast.retrySync")}
            className="mt-4 h-12 w-12 items-center justify-center rounded-full border border-border-default bg-surface-card"
            style={nativeWindFallbacks.borderDefault}
            onPress={mode.onRetrySync}
          >
            <RotateCcw size={18} color={colors.text.secondary} />
          </Pressable>
        ) : !hasDue && mode.id === "podcast" ? null : (
          <Pressable
            accessibilityRole="button"
            disabled={mode.starting}
            style={mode.starting ? { opacity: 0.6 } : undefined}
            className="mt-4 flex-row items-center rounded-full bg-text-primary px-5 py-3"
            onPress={mode.onStart}
          >
            <Text className="text-sm font-bold text-text-inverse">
              {mode.starting ? t("common:status.loading") : buttonLabel}
            </Text>
            <ForwardArrowIcon
              size={15}
              color={colors.text.inverse}
              style={themedReviewHubStyles.buttonIcon}
            />
          </Pressable>
        )}
      </View>
    </View>
  );
});

const reviewHubStyles = createThemedStyles(({ colors }) => ({
  buttonIcon: {
    marginStart: 6,
  },
  coverStage: {
    aspectRatio: REVIEW_COVER_ASPECT_RATIO,
    // Compact Android viewports should not let the fixed cover dominate the page.
    // Keep the existing iPhone size and reserve the same frame while loading.
    width: Platform.OS === "android" ? ("60%" as const) : REVIEW_COVER_WIDTH,
    minWidth: Platform.OS === "android" ? 200 : undefined,
    maxWidth: REVIEW_COVER_WIDTH,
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
  modeTabBar: { direction: "ltr", marginHorizontal: 16, overflow: "hidden" },
  modeTabScroll: { flexGrow: 0 },
  modeTabStrip: { direction: "ltr", flexDirection: "row" },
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
  loadingCard: {
    alignItems: "center",
    paddingVertical: 12,
  },
  loadingCover: {
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: rgbaToken(colors.surface.subtleRgb, 0.5),
    borderColor: colors.border.default,
    borderRadius: 24,
    borderWidth: 1,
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
