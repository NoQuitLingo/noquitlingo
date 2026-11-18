import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useAnalyticsStoppingPoint } from "../../../telemetry/useActiveLearning";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  Platform,
  ScrollView,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { GestureDetector } from "react-native-gesture-handler";
import Reanimated from "react-native-reanimated";
import { PullProgressAffordance } from "../../../components/PullProgressAffordance";
import { useHomeLookupPull } from "../useHomeLookupPull";
import { MobileTabScreen } from "../../../navigation/MobileTabScreen";
import { FocusedScreenContent } from "../../../navigation/FocusedScreenContent";
import { useFocusEffect, useIsFocused, useRouter } from "expo-router";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { authFetch, authService } from "@lumoralingo/api";
import {
  assertReadRefreshSucceeded,
  useNavigationReadModel,
  useStablePreviewSources,
  type ReadRefreshOutcome,
} from "@lumoralingo/shared";
import { Download, ListMusic, Search, Settings } from "lucide-react-native";

import { MobileNavBackdrop } from "../../../components/nav/MobileNavBackdrop";
import { SavedTabQueriesWarmup } from "../SavedTabQueriesWarmup";
import {
  NoHistoryTaskHero,
  type NoHistoryTaskHeroAction,
} from "../../../components/nav/NavCards";
import { ForwardArrowIcon } from "../../../components/ui/DirectionalIcons";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import { audiobookPlaybackService } from "../../../services/AudiobookPlaybackService";
import { startAudiobookListening } from "../../audiobook/startAudiobookListening";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../../components/ui/nativeNotice";
import { mobileRoutes } from "../../../navigation/routes";
import { markReadingPreviewNavigationStart } from "../../reading/previewNavigationTiming";
import {
  getNoHistoryPrimaryPath,
  isNavFullyEmpty,
  resolveAssetUrl,
} from "../../../utils/navHelpers";
import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { getMobileActionFailureFeedback } from "../../../utils/mobileActionFailure";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { HomeCollectionRail } from "../components/HomeCollectionRail";
import {
  NavHomeCollectionLoadingSkeleton,
  NavHomeLoadingSkeleton,
} from "../components/NavHomeSkeleton";
import { NavCoverAuthBoundary } from "../components/NavCoverAuthBoundary";
import { markStartupPhase } from "../../diagnostics/startupTimeline";
import {
  buildContinueItems,
  buildMobileCollectionCounts,
  buildSourceSummaryPreviewSources,
} from "../navDashboardBuilders";
import type { CollectionId, ContinueItem, SourceCard } from "../navTypes";
import {
  ContinueCardCopyMobile,
  getContinueCardSlotWidth,
  StackedContinueCardMobile,
} from "../stackedContinueCard";
import { useRefreshDashboardOnFocus } from "../useRefreshDashboardOnFocus";

import {
  featureReleaseStatus,
  filterNavigationContinueItems,
  filterNavigationSummary,
  isNavigationCollectionEnabled,
} from "@lumoralingo/shared/feature-release";
import { useBetaFeaturesEnabled } from "../../../hooks/useFeatureEnabled";

const COLLECTION_IDS: CollectionId[] = [
  "reading",
  "audiobook",
  "podcast",
  "visual-reading",
];

const COLLECTION_HUB_PATHS: Record<CollectionId, string> = {
  reading: mobileRoutes.tabLibrary(),
  audiobook: mobileRoutes.audiobookLibrary(),
  podcast: mobileRoutes.podcastRoot(),
  "visual-reading": mobileRoutes.visualReadingLibrary(),
};

const COLLECTION_SETUP_PATHS: Record<CollectionId, string> = {
  reading: mobileRoutes.tabLibrary(),
  audiobook: mobileRoutes.audiobookLibrary(),
  podcast: mobileRoutes.podcastSearchTab(),
  "visual-reading": mobileRoutes.visualReadingLibrary(),
};

const navScreenStyles = createThemedStyles(({ colors }) => ({
  body: { flex: 1 },
  lookupPull: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    alignItems: "center",
    pointerEvents: "none",
  },
  lookupArrow: {
    color: colors.action.primaryFg,
    fontSize: 20,
    fontWeight: "800",
    lineHeight: 22,
  },
  continueCardSlot: {
    marginEnd: 12,
  },
  continueLoadingFrame: {
    alignItems: "center",
    justifyContent: "center",
  },
  continueRailContent: {
    paddingEnd: 8,
    paddingTop: 12,
  },
  podcastHubHint: {
    alignItems: "center",
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
  scrollContent: {
    paddingBottom: 120,
  },
}));

function PodcastHubHints({ testID }: { testID: string }) {
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(navScreenStyles);
  return (
    <View className="flex-row items-center gap-1" testID={testID}>
      <View style={styles.podcastHubHint}>
        <Search size={12} color={colors.text.muted} />
      </View>
      <View style={styles.podcastHubHint}>
        <Download size={12} color={colors.text.muted} />
      </View>
      <View style={styles.podcastHubHint}>
        <ListMusic size={12} color={colors.text.muted} />
      </View>
    </View>
  );
}

const deferNavSideEffect = (callback: () => void) => {
  const run = () => setTimeout(callback, 0);
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run);
    return;
  }
  run();
};

export default function NavScreen() {
  const cache = getMobileClientCache();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getAdmission(), [cache]),
  );

  return (
    <NavCoverAuthBoundary>
      <ScopedNavContent
        key={admission.epoch}
        admitted={admission.scope !== null}
      />
    </NavCoverAuthBoundary>
  );
}

function ScopedNavContent({ admitted }: { admitted: boolean }) {
  const focused = useIsFocused();
  const [homeReady, setHomeReady] = useState(false);
  useAnalyticsStoppingPoint(admitted && homeReady);
  const onHomeReady = useCallback(() => setHomeReady(true), []);
  return (
    <>
      {/* Start the bounded local Library restore at admission, so a quick tab
          switch does not miss its opportunity. Secondary warmups still wait
          for usable Home data; retain these non-visual owners while hidden. */}
      {admitted ? (
        <SavedTabQueriesWarmup secondaryReady={homeReady || !focused} />
      ) : null}
      <FocusedScreenContent>
        <NavDashboard onHomeReady={onHomeReady} />
      </FocusedScreenContent>
    </>
  );
}

const NavDashboard = memo(function NavDashboard({
  onHomeReady,
}: {
  onHomeReady: () => void;
}) {
  const { colors, surfaces, nativeWindFallbacks } = useMobileTheme();
  const styles = useThemedStyles(navScreenStyles);
  const { formatMessage, formatter, locale, t } = useI18n();
  const router = useRouter();
  const playIntent = useRef(0);
  const resumeInFlight = useRef<string | null>(null);
  const [resolvingAudiobookId, setResolvingAudiobookId] = useState<
    string | null
  >(null);
  const { width: viewportWidth } = useWindowDimensions();
  const [isNavScreenFocused, setIsNavScreenFocused] = useState(false);
  const [sourcePreviewSeed] = useState(() =>
    Math.floor(Math.random() * 0x100000000),
  );

  const contentWidth = Math.max(280, viewportWidth - 40);
  const continueCardWidth = Math.min(182, Math.max(150, contentWidth * 0.46));
  const continueLoadingMinHeight = continueCardWidth * 1.5 + 48;
  const sourceCardWidth = Math.max(120, (contentWidth - 14) / 2);

  useEffect(
    () => () => {
      playIntent.current += 1;
    },
    [],
  );

  useEffect(() => {
    markStartupPhase("home-route-mount");
    trackScreenView("nav_dashboard", { dashboard_view: "home" });
  }, []);

  useFocusEffect(
    useCallback(() => {
      markStartupPhase("home-focus", false);
      setIsNavScreenFocused(true);
      return () => setIsNavScreenFocused(false);
    }, []),
  );

  const betaEnabled = useBetaFeaturesEnabled();
  const enabledCollectionIds = useMemo(
    () =>
      COLLECTION_IDS.filter((id) =>
        isNavigationCollectionEnabled(id, betaEnabled),
      ),
    [betaEnabled],
  );
  const navigation = useNavigationReadModel({
    cache: getMobileClientCache(),
    request: authFetch,
    locale,
  });
  const { continued: continueQuery, summary: sourceSummaryQuery } =
    navigation.data;
  const {
    refreshContinue: refetchContinue,
    refreshSummary,
    revalidate,
  } = navigation.actions;

  const retryHomeRead = useCallback(
    async (...reads: Array<() => Promise<ReadRefreshOutcome>>) => {
      const cache = getMobileClientCache();
      const admission = cache.getAdmission();
      const runtimeCurrent = authService.captureRuntimeGuard();
      try {
        assertReadRefreshSucceeded(
          await Promise.all(reads.map((read) => read())),
        );
      } catch {
        if (runtimeCurrent() && cache.getAdmission().epoch === admission.epoch)
          showRefreshNotice(
            describeMessage("navigation:dashboard.errors.homeMessage"),
          );
      }
    },
    [],
  );

  // Runtime mutation/progress invalidation already targets mounted Query owners.
  // Focus is ordinary revalidation, never an explicit denial retry.
  useRefreshDashboardOnFocus({ enabled: true, refetch: revalidate });

  const sourceSummary = useMemo(
    () =>
      filterNavigationSummary(sourceSummaryQuery.value ?? null, betaEnabled),
    [sourceSummaryQuery.value, betaEnabled],
  );
  const hasHomeData = Boolean(continueQuery.value || sourceSummary);
  useEffect(() => {
    if (hasHomeData) onHomeReady();
  }, [hasHomeData, onHomeReady]);
  const collectionCounts = useMemo(
    () => buildMobileCollectionCounts(sourceSummary),
    [sourceSummary],
  );
  const collections = useMemo(
    () =>
      enabledCollectionIds.map((id) => ({
        id,
        count: collectionCounts[id] || 0,
        title:
          id === "visual-reading" && featureReleaseStatus.comics === "beta"
            ? t("settings:betaFeatures.label", {
                title: t(
                  "navigation:dashboard.collections.visualReading.title",
                ),
              })
            : t(
                id === "reading"
                  ? "navigation:dashboard.collections.reading.title"
                  : id === "audiobook"
                    ? "navigation:dashboard.collections.audiobook.title"
                    : id === "podcast"
                      ? "navigation:dashboard.collections.podcast.title"
                      : "navigation:dashboard.collections.visualReading.title",
              ),
        description: t(
          id === "reading"
            ? "navigation:dashboard.collections.reading.description"
            : id === "audiobook"
              ? "navigation:dashboard.collections.audiobook.description"
              : id === "podcast"
                ? "navigation:dashboard.collections.podcast.description"
                : "navigation:dashboard.collections.visualReading.description",
        ),
      })),
    [collectionCounts, t, enabledCollectionIds],
  );
  const collectionEmptyMeta = useMemo(() => {
    const browseDescription = (count: number) =>
      t("navigation:dashboard.sourceAvailable", {
        count,
        formattedCount: formatter.formatNumber(count),
      });
    return {
      reading: {
        setupDescription: t("navigation:dashboard.empty.reading.description"),
        setupActionLabel: t("navigation:dashboard.empty.reading.setup"),
        browseActionLabel: t("navigation:dashboard.empty.reading.browse"),
        browseDescription,
        heroLabel: t("navigation:dashboard.empty.reading.hero"),
      },
      audiobook: {
        setupDescription: t("navigation:dashboard.empty.audiobook.description"),
        setupActionLabel: t("navigation:dashboard.empty.audiobook.setup"),
        browseActionLabel: t("navigation:dashboard.empty.audiobook.browse"),
        browseDescription,
        heroLabel: t("navigation:dashboard.empty.audiobook.hero"),
      },
      podcast: {
        setupDescription: t("navigation:dashboard.empty.podcast.description"),
        setupActionLabel: t("navigation:dashboard.empty.podcast.setup"),
        browseActionLabel: t("navigation:dashboard.empty.podcast.browse"),
        browseDescription,
        heroLabel: t("navigation:dashboard.empty.podcast.hero"),
      },
      "visual-reading": {
        setupDescription: t(
          "navigation:dashboard.empty.visualReading.description",
        ),
        setupActionLabel: t("navigation:dashboard.empty.visualReading.setup"),
        browseActionLabel: t("navigation:dashboard.empty.visualReading.browse"),
        browseDescription,
        heroLabel: t("navigation:dashboard.empty.visualReading.hero"),
      },
    } satisfies Record<
      CollectionId,
      {
        setupDescription: string;
        setupActionLabel: string;
        browseActionLabel: string;
        browseDescription: (count: number) => string;
        heroLabel: string;
      }
    >;
  }, [formatter, t]);

  const sourceSummaryPreviewSources = useMemo(
    () =>
      buildSourceSummaryPreviewSources({
        assetUrlResolver: resolveAssetUrl,
        formatNumber: formatter.formatNumber,
        summary: sourceSummary,
        t,
      }),
    [formatter, sourceSummary, t],
  );
  const homePreviewSources = useStablePreviewSources({
    sources: sourceSummaryPreviewSources,
    counts: collectionCounts,
    limit: 12,
    seed: sourcePreviewSeed,
    admission: getMobileClientCache().getAdmission(),
  });

  const continueItems = useMemo<ContinueItem[]>(
    () =>
      buildContinueItems({
        assetUrlResolver: resolveAssetUrl,
        continueRecords: filterNavigationContinueItems(
          continueQuery.value?.items ?? [],
          betaEnabled,
        ),
        formatNumber: formatter.formatNumber,
        t,
      }),
    [continueQuery.value, formatter, t, betaEnabled],
  );
  const continueCardLayoutStyles = useMemo(() => {
    const slots = new Map<string, { width: number }>();
    for (const item of continueItems) {
      slots.set(item.id, {
        width: getContinueCardSlotWidth(item, continueCardWidth),
      });
    }
    return {
      content: { alignSelf: "center" as const, width: continueCardWidth },
      slots,
    };
  }, [continueCardWidth, continueItems]);

  const openDictionary = useCallback(() => {
    router.push(mobileRoutes.dictionary() as never);
  }, [router]);
  const lookup = useHomeLookupPull({
    enabled: isNavScreenFocused,
    onOpen: openDictionary,
  });

  const openPath = useCallback(
    (path: string, origin = "nav") => {
      let mobilePath = mapBackendRouteToMobile(path);
      if (origin === "continue_card" && mobilePath.startsWith("/reading/")) {
        const separator = mobilePath.includes("?") ? "&" : "?";
        mobilePath = `${mobilePath}${separator}resume=1&resume_nonce=${Date.now()}`;
      }
      if (mobilePath.startsWith("/reading/")) {
        markReadingPreviewNavigationStart(
          origin === "continue_card" ? "continue_card" : "nav",
        );
      }
      router.push(mobilePath as never);
      deferNavSideEffect(() => {
        trackEvent({
          event_name: "nav_open_route",
          module: "nav",
          action: "open_route",
          source_type: "mobile_nav",
          content_id: mobilePath,
          attributes: { path: mobilePath, origin, original_path: path },
        });
      });
    },
    [router],
  );

  const resumeAudiobook = useCallback(
    async (bookId: string) => {
      if (resumeInFlight.current === bookId) return;
      const intent = ++playIntent.current;
      const isCurrent = authService.captureRuntimeGuard();
      resumeInFlight.current = bookId;
      setResolvingAudiobookId(bookId);
      try {
        const playback = audiobookPlaybackService.getSnapshot();
        if (playback.activeBookId === bookId) {
          if (!playback.isAudioPlaying && !playback.isAudioBuffering)
            await audiobookPlaybackService.resume();
        } else {
          await startAudiobookListening({
            bookId,
            playbackRate: playback.playbackRate,
            isCurrent: () => intent === playIntent.current && isCurrent(),
          });
        }
        if (intent !== playIntent.current || !isCurrent()) return;
        router.push(mobileRoutes.audiobookNowPlaying(bookId) as never);
      } catch (error) {
        if (intent !== playIntent.current || !isCurrent()) return;
        reportMobileActionFailure(error, {
          operation: "audiobook.home.resume",
        });
        showNativeNotice({
          message: t("content:audiobook.playFailed"),
          tone: "warning",
          dedupeKey: `audiobook-home-resume-${bookId}`,
        });
      } finally {
        if (intent === playIntent.current) {
          resumeInFlight.current = null;
          setResolvingAudiobookId(null);
        }
      }
    },
    [router, t],
  );

  const openCollection = useCallback(
    (collectionId: CollectionId) => {
      if (collectionId === "reading")
        markStartupPhase("books-navigation-press", false);
      playMobileHaptic("selection");
      openPath(COLLECTION_HUB_PATHS[collectionId], "collection_card");
      deferNavSideEffect(() => {
        trackEvent({
          event_name: "nav_open_collection",
          module: "nav",
          action: "open_collection",
          source_type: "mobile_nav",
          content_id: collectionId,
        });
      });
    },
    [openPath],
  );

  const openSetupDestination = useCallback(
    (collectionId: CollectionId) => {
      openPath(COLLECTION_SETUP_PATHS[collectionId], "collection_setup");
    },
    [openPath],
  );

  const openSource = useCallback(
    (source: SourceCard) => {
      if (source.isProblem || source.sourceType === "epub") {
        openCollection(source.collectionId);
        return;
      }
      if (source.sourceType === "audiobook") {
        void resumeAudiobook(source.itemId);
        return;
      }

      const path =
        source.sourceType === "podcast"
          ? mobileRoutes.podcastFeed(source.itemId)
          : source.sourceType === "comic"
            ? mobileRoutes.comicReader(source.itemId)
            : mobileRoutes.pdfReader(source.itemId);
      openPath(path, "source_card");
      deferNavSideEffect(() => {
        trackEvent({
          event_name: "nav_open_source",
          module: "nav",
          action: "open_source",
          source_type: source.sourceType,
          content_id: source.itemId,
          attributes: { source_card_id: source.id },
        });
      });
    },
    [openCollection, openPath, resumeAudiobook],
  );

  const hasSourceData = Boolean(sourceSummary);
  const isNoHistoryAndAllSourcesEmpty =
    hasSourceData &&
    isNavFullyEmpty({
      continueItemsCount: continueItems.length,
      collectionCounts,
    });
  const noHistoryHeroProps: {
    title?: string;
    description?: string;
    actions: NoHistoryTaskHeroAction[];
  } = (() => {
    if (isNoHistoryAndAllSourcesEmpty) {
      return {
        title: t("navigation:dashboard.home.allEmptyTitle"),
        description: t("navigation:dashboard.home.allEmptyDescription"),
        actions: [
          {
            id: "podcast-search",
            label: t("navigation:dashboard.actions.findPodcasts"),
            onPress: () => openSetupDestination("podcast"),
            variant: "primary",
          },
          {
            id: "library",
            label: t("navigation:dashboard.actions.openSources"),
            onPress: () => openSetupDestination("reading"),
          },
          ...(isNavigationCollectionEnabled("visual-reading", betaEnabled)
            ? [
                {
                  id: "comics",
                  label: t("navigation:dashboard.actions.openVisualReading"),
                  onPress: () => openSetupDestination("visual-reading"),
                },
              ]
            : []),
        ],
      };
    }

    if (hasSourceData) {
      const actions: NoHistoryTaskHeroAction[] = [];
      for (const collectionId of enabledCollectionIds) {
        if ((collectionCounts[collectionId] || 0) <= 0) continue;
        actions.push({
          id: collectionId,
          label: collectionEmptyMeta[collectionId].heroLabel,
          onPress: () => openCollection(collectionId),
          variant: actions.length === 0 ? "primary" : "secondary",
        });
        if (actions.length >= 3) break;
      }
      return {
        title: t("navigation:dashboard.home.firstSessionTitle"),
        description: t("navigation:dashboard.home.firstSessionDescription"),
        actions:
          actions.length > 0
            ? actions
            : [
                {
                  id: "podcast-search",
                  label: t("navigation:dashboard.actions.findPodcasts"),
                  onPress: () => openSetupDestination("podcast"),
                  variant: "primary",
                },
              ],
      };
    }

    return {
      actions: enabledCollectionIds.slice(0, 3).map((collectionId, index) => ({
        id: collectionId,
        label: t(
          collectionId === "reading"
            ? "navigation:dashboard.actions.startReading"
            : collectionId === "audiobook"
              ? "navigation:dashboard.actions.startAudiobook"
              : "navigation:dashboard.actions.startPodcast",
        ),
        onPress: () =>
          openPath(getNoHistoryPrimaryPath(collectionId), "no_history_primary"),
        variant: index === 0 ? "primary" : "secondary",
      })),
    };
  })();

  const isOnline = useSyncExternalStore(
    (listener) => onlineManager.subscribe(listener),
    () => onlineManager.isOnline(),
    () => true,
  );
  const isAppFocused = useSyncExternalStore(
    (listener) => focusManager.subscribe(listener),
    () => focusManager.isFocused(),
    () => true,
  );
  const waitingForForeground = !isAppFocused && isOnline;
  const continueLoading =
    !continueQuery.value &&
    (continueQuery.isLoading ||
      continueQuery.isRefreshing ||
      (waitingForForeground && continueQuery.isDeferred));
  const continueError =
    !continueQuery.value && !continueLoading ? continueQuery.error : null;
  const homeSourcesLoading =
    !sourceSummary &&
    (sourceSummaryQuery.isLoading ||
      sourceSummaryQuery.isRefreshing ||
      (waitingForForeground && sourceSummaryQuery.isDeferred));
  const homeSourcesError =
    !sourceSummary && !homeSourcesLoading ? sourceSummaryQuery.error : null;
  // A settled Continue miss cannot fail the dashboard while its saved source
  // summary is still restoring. Either admitted section can end global loading.
  const loading =
    !continueQuery.value &&
    !sourceSummary &&
    !homeSourcesError &&
    (continueLoading || homeSourcesLoading);
  const error = !sourceSummary && !loading ? continueError : null;
  const hasReadingMetadata =
    collectionCounts.reading > 0 && homePreviewSources.reading.length > 0;
  useEffect(() => {
    if (hasReadingMetadata) markStartupPhase("home-metadata-admitted");
  }, [hasReadingMetadata]);
  useEffect(() => {
    if (isNavScreenFocused && hasReadingMetadata && !loading && !error)
      markStartupPhase("home-metadata-commit", false);
  }, [isNavScreenFocused, hasReadingMetadata, loading, error]);
  const formatSourcesFailureMessage = useCallback(
    (failure: unknown) =>
      formatMessage(
        getMobileActionFailureFeedback(failure, {
          titleDescriptor: describeMessage(
            "navigation:dashboard.errors.sourcesTitle",
          ),
          messageDescriptor: describeMessage(
            "navigation:dashboard.errors.sourcesMessage",
          ),
        }).messageDescriptor,
      ),
    [formatMessage],
  );
  const resolveRenderCoverUri = useCallback(
    (uri?: string | null) => uri ?? null,
    [],
  );
  const downloadsRecoveryAction = (
    <TouchableOpacity
      accessibilityRole="button"
      testID="mobile-home-downloads-recovery"
      className="self-start flex-row items-center gap-2 px-3 py-3 mt-3 rounded-lg border border-border-default"
      style={nativeWindFallbacks.borderDefault}
      onPress={() => router.push(mobileRoutes.podcastDownloadsTab() as never)}
    >
      <Download size={18} color={colors.text.secondary} />
      <Text className="text-text-secondary font-semibold">
        {t("podcast:tabs.downloads")}
      </Text>
    </TouchableOpacity>
  );

  const dashboardStatus = loading ? (
    <NavHomeLoadingSkeleton contentWidth={contentWidth} />
  ) : error ? (
    <View
      className="bg-surface-card border border-border-default rounded-2xl p-4 mt-2"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text className="text-text-primary font-semibold">
        {t("navigation:dashboard.errors.dashboardTitle")}
      </Text>
      <Text className="text-text-muted text-xs mt-1 leading-5">
        {formatMessage(
          getMobileActionFailureFeedback(error, {
            titleDescriptor: describeMessage(
              "navigation:dashboard.errors.dashboardTitle",
            ),
            messageDescriptor: describeMessage(
              "navigation:dashboard.errors.dashboardMessage",
            ),
          }).messageDescriptor,
        )}
      </Text>
      <TouchableOpacity
        className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-surface-raised"
        style={nativeWindFallbacks.borderDefault}
        onPress={() => void retryHomeRead(refetchContinue, refreshSummary)}
      >
        <Text className="text-text-secondary text-[11px] font-bold uppercase">
          {t("common:actions.retry")}
        </Text>
      </TouchableOpacity>
      {downloadsRecoveryAction}
    </View>
  ) : null;

  return (
    <MobileTabScreen testID="mobile-home-screen">
      <MobileNavBackdrop />
      <View style={styles.body}>
        <GestureDetector gesture={lookup.gesture}>
          <Reanimated.ScrollView
            onScroll={lookup.onScroll}
            scrollEventThrottle={16}
            testID="mobile-home-scroll"
            className="relative flex-1 px-5 pt-7"
            style={surfaces.pageBackground}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}
          >
            <View className="mb-2 mt-3 flex-row items-center gap-1">
              <Text
                className="flex-1 text-text-primary text-2xl leading-8 font-bold tracking-tight"
                accessibilityRole="header"
                accessibilityActions={[
                  { name: "lookup", label: t("dictionary:lookup.open") },
                ]}
                onAccessibilityAction={({ nativeEvent }) => {
                  if (nativeEvent.actionName === "lookup") lookup.open();
                }}
              >
                {t("navigation:dashboard.home.continueTitle")}
              </Text>
              {Platform.OS !== "web" ? (
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel={t("navigation:tabs.settings")}
                  className="shrink-0 p-3 -me-3"
                  testID="mobile-home-settings"
                  onPress={() =>
                    router.push(mobileRoutes.tabSettings() as never)
                  }
                >
                  <Settings size={22} color={colors.text.primary} />
                </TouchableOpacity>
              ) : null}
            </View>
            {dashboardStatus}

            {!sourceSummary && !isOnline && !error && !homeSourcesError ? (
              <View
                className="bg-surface-card border border-border-default rounded-2xl p-4 mt-2"
                style={nativeWindFallbacks.borderDefault}
                testID="mobile-home-offline-recovery"
              >
                <Text className="text-text-muted text-sm">
                  {t("errors:connection.message")}
                </Text>
                {downloadsRecoveryAction}
              </View>
            ) : null}

            {!loading && !error ? (
              <>
                <View>
                  {continueError ? (
                    <View testID="mobile-home-continue-error">
                      <Text className="text-text-muted text-xs mt-1 leading-5">
                        {t("navigation:dashboard.errors.homeMessage")}
                      </Text>
                      <TouchableOpacity
                        onPress={() => void retryHomeRead(refetchContinue)}
                      >
                        <Text className="text-text-secondary text-xs py-3">
                          {t("common:actions.retry")}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  ) : continueLoading ? (
                    <View
                      testID="mobile-home-continue-loading"
                      style={[
                        styles.continueLoadingFrame,
                        { minHeight: continueLoadingMinHeight },
                      ]}
                    >
                      <ActivityIndicator
                        accessibilityLabel={t("common:status.loading")}
                        color={colors.text.primary}
                      />
                    </View>
                  ) : continueItems.length === 0 ? (
                    <NoHistoryTaskHero
                      title={noHistoryHeroProps.title}
                      description={noHistoryHeroProps.description}
                      actions={noHistoryHeroProps.actions}
                    />
                  ) : (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={styles.continueRailContent}
                    >
                      {continueItems.slice(0, 5).map((item, index) => {
                        const record = continueQuery.value?.items.find(
                          (candidate) => candidate.id === item.id,
                        );
                        const path =
                          record?.mode === "audiobook_casual"
                            ? mobileRoutes.audiobookNowPlaying(
                                record.content_id,
                              )
                            : mapBackendRouteToMobile(item.path);
                        return (
                          <View
                            key={item.id}
                            style={[
                              styles.continueCardSlot,
                              continueCardLayoutStyles.slots.get(item.id),
                            ]}
                          >
                            <TouchableOpacity
                              activeOpacity={0.72}
                              disabled={
                                resolvingAudiobookId === record?.content_id
                              }
                              onPress={() => {
                                if (record?.mode === "audiobook_casual")
                                  void resumeAudiobook(record.content_id);
                                else openPath(item.path, "continue_card");
                                deferNavSideEffect(() => {
                                  trackEvent({
                                    event_name: "nav_continue_open",
                                    module: "nav",
                                    action: "open_continue_item",
                                    source_type: item.type,
                                    content_id: item.id,
                                    attributes: {
                                      mode_badge: item.modeBadge,
                                      path,
                                    },
                                  });
                                });
                              }}
                            >
                              <View style={continueCardLayoutStyles.content}>
                                <StackedContinueCardMobile
                                  item={item}
                                  isActive={isNavScreenFocused}
                                  recyclingKey={item.id}
                                  resolveCoverUri={(uri) => uri}
                                  toneIndex={index + 1}
                                />
                                <ContinueCardCopyMobile item={item} />
                              </View>
                            </TouchableOpacity>
                          </View>
                        );
                      })}
                    </ScrollView>
                  )}
                </View>

                <View>
                  {homeSourcesLoading ? (
                    <NavHomeCollectionLoadingSkeleton />
                  ) : homeSourcesError ? (
                    <View
                      className="bg-surface-card border border-border-default rounded-2xl p-4"
                      style={nativeWindFallbacks.borderDefault}
                    >
                      <Text className="text-text-primary font-semibold">
                        {t("navigation:dashboard.errors.sourcesTitle")}
                      </Text>
                      <Text className="text-text-muted text-xs mt-1 leading-5">
                        {formatSourcesFailureMessage(homeSourcesError)}
                      </Text>
                      <TouchableOpacity
                        className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-surface-raised"
                        style={nativeWindFallbacks.borderDefault}
                        onPress={() => void retryHomeRead(refreshSummary)}
                      >
                        <Text className="text-text-secondary text-[11px] font-bold uppercase">
                          {t("navigation:dashboard.actions.retrySources")}
                        </Text>
                      </TouchableOpacity>
                      {downloadsRecoveryAction}
                    </View>
                  ) : (
                    <View className="mt-4" testID="mobile-home-collections">
                      {collections.map((collection) => {
                        const sourceList = homePreviewSources[collection.id];
                        const emptyMeta = collectionEmptyMeta[collection.id];
                        const hasAvailableSources = collection.count > 0;
                        return (
                          <View
                            key={collection.id}
                            className="border-t border-border-default py-5"
                            style={nativeWindFallbacks.borderDefault}
                            testID={`mobile-home-collection-strip-${collection.id}`}
                          >
                            <TouchableOpacity
                              activeOpacity={0.76}
                              accessibilityLabel={t(
                                "navigation:dashboard.a11y.openCollection",
                                { title: collection.title },
                              )}
                              testID={`mobile-home-collection-header-${collection.id}`}
                              onPress={() => openCollection(collection.id)}
                            >
                              <View className="flex-row items-start justify-between gap-3">
                                <View className="flex-1">
                                  <Text
                                    className="text-text-primary text-base font-bold"
                                    numberOfLines={1}
                                  >
                                    {collection.title}
                                  </Text>
                                  {!hasAvailableSources ? (
                                    <Text
                                      className="text-text-muted text-xs leading-5"
                                      numberOfLines={2}
                                    >
                                      {collection.description}
                                    </Text>
                                  ) : null}
                                </View>
                                <View className="mt-0.5 flex-row items-center gap-2">
                                  {collection.id === "podcast" ? (
                                    <PodcastHubHints testID="mobile-home-collection-hub-hints-podcast" />
                                  ) : null}
                                  <View
                                    className="flex-row items-center rounded-full border border-border-default bg-surface-raised px-2.5 py-1"
                                    style={nativeWindFallbacks.borderDefault}
                                  >
                                    <Text className="text-text-muted text-[10px] font-bold uppercase me-1">
                                      {t("navigation:dashboard.sourceCount", {
                                        count: collection.count,
                                        formattedCount: formatter.formatNumber(
                                          collection.count,
                                        ),
                                      })}
                                    </Text>
                                    <ForwardArrowIcon
                                      size={12}
                                      color={colors.text.muted}
                                    />
                                  </View>
                                </View>
                              </View>
                            </TouchableOpacity>

                            {sourceList.length > 0 ? (
                              <HomeCollectionRail
                                collectionId={collection.id}
                                imageAuthToken={null}
                                onEnterCollection={openCollection}
                                onOpenSource={openSource}
                                resolveRenderCoverUri={resolveRenderCoverUri}
                                sourceCardWidth={sourceCardWidth}
                                sources={sourceList}
                              />
                            ) : (
                              <TouchableOpacity
                                activeOpacity={0.76}
                                accessibilityLabel={
                                  hasAvailableSources
                                    ? emptyMeta.browseActionLabel
                                    : emptyMeta.setupActionLabel
                                }
                                accessibilityRole="button"
                                className="mt-4 rounded-2xl border border-border-default bg-surface-card px-4 py-4"
                                style={nativeWindFallbacks.borderDefault}
                                onPress={() =>
                                  hasAvailableSources
                                    ? openCollection(collection.id)
                                    : openSetupDestination(collection.id)
                                }
                              >
                                <Text className="text-text-primary text-sm font-bold">
                                  {hasAvailableSources
                                    ? emptyMeta.browseActionLabel
                                    : emptyMeta.setupActionLabel}
                                </Text>
                                <Text className="text-text-muted text-xs mt-2 leading-5">
                                  {hasAvailableSources
                                    ? emptyMeta.browseDescription(
                                        collection.count,
                                      )
                                    : emptyMeta.setupDescription}
                                </Text>
                                <Text className="text-action-primary-bg text-[11px] font-bold uppercase mt-3">
                                  {hasAvailableSources
                                    ? t("navigation:dashboard.actions.browse")
                                    : t(
                                        "navigation:dashboard.actions.startSetup",
                                      )}
                                </Text>
                              </TouchableOpacity>
                            )}
                          </View>
                        );
                      })}
                    </View>
                  )}
                </View>
              </>
            ) : null}
          </Reanimated.ScrollView>
        </GestureDetector>
        <View
          style={styles.lookupPull}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <PullProgressAffordance
            direction="down"
            reducedMotion={lookup.reducedMotion}
            pullValue={lookup.pullProgress}
            translateDistance={12}
            progressRingTestID="mobile-home-lookup-progress-ring"
            testID="mobile-home-lookup-affordance"
          >
            <Text style={styles.lookupArrow}>↓</Text>
          </PullProgressAffordance>
        </View>
      </View>
    </MobileTabScreen>
  );
});
