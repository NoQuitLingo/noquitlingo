import { message as describeMessage } from "@lumoralingo/i18n";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useI18n } from "@lumoralingo/i18n/react";
import { useAnalyticsStoppingPoint } from "../../../telemetry/useActiveLearning";
import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  ActivityIndicator,
  type AccessibilityActionEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  Platform,
  ScrollView,
  TouchableOpacity,
  View,
} from "react-native";
import {
  canAnchorViewport,
  ReadingAnchor,
} from "../../../../modules/reading-end-anchor";
import { ChromeText as Text } from "../../../components/ui/ChromeText";
import { StyledPressable } from "../../../components/ui/StyledPressable";
import { GestureDetector } from "react-native-gesture-handler";
import Reanimated from "react-native-reanimated";
import { PullProgressAffordance } from "../../../components/PullProgressAffordance";
import { useHomeLookupPull } from "../useHomeLookupPull";
import { MobileTabScreen } from "../../../navigation/MobileTabScreen";
import {
  useBoundedViewport,
  useMeasuredTabInsets,
  useMobileWindowFrame,
  useTabPlayerClearance,
} from "../../../lib/mobileWindowInsets";
import { FocusedScreenContent } from "../../../navigation/FocusedScreenContent";
import {
  Redirect,
  useFocusEffect,
  useIsFocused,
  usePathname,
  useRouter,
} from "expo-router";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { authFetch, authService } from "@lumoralingo/api";
import {
  assertReadRefreshSucceeded,
  useContentUploadShelfRefresh,
  useNavigationReadModel,
  useStablePreviewSources,
  type ReadRefreshOutcome,
} from "@lumoralingo/shared";
import { Download, RefreshCw, Settings } from "lucide-react-native";

import { MobileNavBackdrop } from "../../../components/nav/MobileNavBackdrop";
import { SavedTabQueriesWarmup } from "../SavedTabQueriesWarmup";
import {
  ForwardArrowIcon,
  ForwardChevronIcon,
} from "../../../components/ui/DirectionalIcons";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { playMobileHaptic } from "../../../lib/mobileHaptics";
import { audiobookPlaybackService } from "../../../services/AudiobookPlaybackService";
import { preparePodcastArtworkPreview } from "../../podcast/podcastArtworkPreview";
import { usePlayerCoverTransition } from "../../player/PlayerCoverTransition";
import { startAudiobookListening } from "../../audiobook/startAudiobookListening";
import { reportMobileActionFailure } from "../../../utils/mobileActionFailure";
import {
  showNativeNotice,
  showRefreshNotice,
} from "../../../components/ui/nativeNotice";
import { isTabNavigatorPath, mobileRoutes } from "../../../navigation/routes";
import { markReadingPreviewNavigationStart } from "../../reading/previewNavigationTiming";
import { isNavFullyEmpty, resolveAssetUrl } from "../../../utils/navHelpers";
import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { getMobileActionFailureFeedback } from "../../../utils/mobileActionFailure";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";
import { HomeCollectionRail } from "../components/HomeCollectionRail";
import { useAiConsent } from "../../ai-consent/useAiConsent";
import { HomeEmptyShowcase } from "../components/HomeEmptyShowcase";
import { HomeSetupGuide } from "../components/HomeSetupGuide";
import { useHomeSetup } from "../useHomeSetup";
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
  ContinueBookHideButton,
  ContinueCardCopyMobile,
  getContinueCardSlotWidth,
  StackedContinueCardMobile,
} from "../stackedContinueCard";
import { useContinueBookHide } from "../useContinueBookHide";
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

let nextLibraryEntry = 0;

const HOME_SCROLL_BOTTOM_PADDING = 120;
const CONTINUE_CARD_GAP = 12;
const continueCoverUri = (uri?: string) => uri;
const HOME_HORIZONTAL_GUTTERS = 40;
// Top padding, heading, gap, and setup action.
const EMPTY_HOME_CHROME_HEIGHT = 8 + 44 + 8 + 48;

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
    marginEnd: CONTINUE_CARD_GAP,
  },
  continuePressed: { opacity: 0.72 },
  continueLoadingFrame: {
    alignItems: "center",
    justifyContent: "center",
  },
  continueRailContent: {
    paddingEnd: 8,
    paddingTop: 12,
  },
  scrollContent: {
    paddingBottom: HOME_SCROLL_BOTTOM_PADDING,
  },
  fillEmpty: { flexGrow: 1 },
  recovery: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    columnGap: 12,
    paddingVertical: 6,
  },
  recoveryMessage: {
    flexGrow: 1,
    flexShrink: 1,
    color: colors.text.secondary,
    fontSize: 14,
    lineHeight: 20,
  },
  recoveryAction: {
    minHeight: 44,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  recoveryLabel: {
    color: colors.text.primary,
    fontSize: 14,
    fontWeight: "600",
  },
}));

function HomeReadRecovery({
  message,
  label,
  testID,
  onRetry,
  trailingAction,
}: {
  message: string;
  label: string;
  testID: string;
  onRetry: () => void;
  trailingAction?: ReactNode;
}) {
  const styles = useThemedStyles(navScreenStyles);
  const { colors } = useMobileTheme();
  return (
    <View style={styles.recovery} testID={testID}>
      <Text style={styles.recoveryMessage}>{message}</Text>
      <TouchableOpacity
        accessibilityRole="button"
        onPress={onRetry}
        style={styles.recoveryAction}
      >
        <RefreshCw size={16} color={colors.text.primary} />
        <Text style={styles.recoveryLabel}>{label}</Text>
      </TouchableOpacity>
      {trailingAction}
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
      <ScopedNavContent key={admission.epoch} scope={admission.scope} />
    </NavCoverAuthBoundary>
  );
}

function ScopedNavContent({ scope }: { scope: string | null }) {
  const focused = useIsFocused();
  const pathname = usePathname();
  const [homeReady, setHomeReady] = useState(false);
  const [canRetainDashboard, setCanRetainDashboard] = useState(false);
  const [statsWindowOpen, setStatsWindowOpen] = useState(false);
  useEffect(() => {
    if (Platform.OS !== "android") return;
    if (!focused || !homeReady || !scope) {
      setStatsWindowOpen(false);
      return;
    }
    // A quick tab change should not compete with even the Stats snapshot header.
    // This timer belongs to Home, not to a shared acquisition or the Stats screen.
    const timer = setTimeout(() => setStatsWindowOpen(true), 2_000);
    return () => clearTimeout(timer);
  }, [focused, homeReady, scope]);
  // An accepted Stats destination already owns the missing report, even
  // while its cold native page is being constructed. Keep the Day observer's
  // grant across that handoff only; every other destination still preempts it.
  const statsSelected =
    Platform.OS === "android" && !focused && pathname === "/stats";
  const restoreOnly =
    !focused || (homeReady && Platform.OS === "android" && !statsWindowOpen);
  useAnalyticsStoppingPoint(!!scope && homeReady);
  const onDashboardState = useCallback((ready: boolean, retain: boolean) => {
    // Warmup readiness is sticky within an admission; paint eligibility is not.
    if (ready) setHomeReady(true);
    setCanRetainDashboard(retain);
  }, []);
  return (
    <>
      {/* Start the bounded local Library restore at admission, so a quick tab
          switch does not miss its opportunity. Secondary warmups still wait
          for usable Home data; hidden tabs retain local readers, not a claim
          to keep acquiring a missing Stats report. */}
      {scope ? (
        <SavedTabQueriesWarmup
          secondaryReady={
            statsSelected || (restoreOnly ? "local-only" : homeReady)
          }
        />
      ) : null}
      {/* Android's native tabs reveal Home before delivering the selection
          to JS. Don't replace its admitted dashboard with a blank fallback
          while visiting a sibling tab. Pushed routes still freeze it. */}
      <FocusedScreenContent
        retainPresented={
          !!scope && canRetainDashboard && isTabNavigatorPath(pathname)
        }
      >
        <NavDashboard scope={scope} onDashboardState={onDashboardState} />
      </FocusedScreenContent>
    </>
  );
}

const NavDashboard = memo(function NavDashboard({
  scope,
  onDashboardState,
}: {
  scope: string | null;
  onDashboardState: (ready: boolean, retain: boolean) => void;
}) {
  const { colors, surfaces, nativeWindFallbacks } = useMobileTheme();
  const styles = useThemedStyles(navScreenStyles);
  const { formatMessage, formatter, locale, t } = useI18n();
  const router = useRouter();
  const playIntent = useRef(0);
  const setOpeningAudiobook = usePlayerCoverTransition()?.setOpeningAudiobook;
  const resumeInFlight = useRef<string | null>(null);
  const [resolvingAudiobookId, setResolvingAudiobookId] = useState<
    string | null
  >(null);
  const {
    width: viewportWidth,
    height: viewportHeight,
    fontScale,
  } = useMobileWindowFrame();
  const isNavScreenFocused = useIsFocused();
  const [refreshingSetupSources, setRefreshingSetupSources] = useState(false);
  const [sourcePreviewSeed] = useState(() =>
    Math.floor(Math.random() * 0x100000000),
  );

  const localInsets = useSafeAreaInsets();
  const insets = useMeasuredTabInsets() ?? localInsets;
  const dockHeight = useTabPlayerClearance();
  const bounded = useBoundedViewport();
  const contentWidth = Math.max(
    280,
    viewportWidth - insets.left - insets.right - HOME_HORIZONTAL_GUTTERS,
  );
  // Leave room for the 2:3 cover, heading and two lines of copy above
  // the player, even with the camera rail on the short landscape pane.
  const extraCopy =
    Math.max(0, (fontScale - 1) * 30) + Math.max(0, fontScale * 28 - 44);
  const cardHeightBudget =
    viewportHeight -
    insets.top -
    (dockHeight || insets.bottom) -
    132 -
    extraCopy;
  // Four regular cards across the short edge also leave room for Books in
  // landscape. Keep that same size in portrait: resizing this first rail
  // shifts every scrolled collection, even when Continue is offscreen.
  const shortEdge = Math.min(viewportWidth, viewportHeight);
  const fourAcross =
    Platform.OS === "ios" && shortEdge >= 600 && fontScale <= 1.15
      ? Math.max(
          140,
          Math.floor(
            (shortEdge - HOME_HORIZONTAL_GUTTERS - 3 * CONTINUE_CARD_GAP) / 4,
          ),
        )
      : Infinity;
  const continueCardWidth = Math.min(
    fourAcross,
    Platform.OS === "ios" && fontScale > 1.5 ? 218 : 182,
    Math.max(150, contentWidth * 0.46),
    // With accessibility text a legible title is more useful than fitting
    // more tiny cards. The rail can scroll and the page owns vertical overflow.
    Platform.OS === "ios"
      ? Math.max(
          fontScale > 1.5 ? 182 : 106,
          Math.floor((cardHeightBudget * 2) / 3),
        )
      : Infinity,
  );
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
      return () => {
        playIntent.current += 1;
        resumeInFlight.current = null;
        setOpeningAudiobook?.(null);
        setResolvingAudiobookId(null);
      };
    }, [setOpeningAudiobook]),
  );

  const betaEnabled = useBetaFeaturesEnabled();
  const enabledCollectionIds = useMemo(
    () =>
      COLLECTION_IDS.filter((id) =>
        isNavigationCollectionEnabled(id, betaEnabled),
      ),
    [betaEnabled],
  );
  const cache = getMobileClientCache();
  const navigation = useNavigationReadModel({
    cache,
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
  useContentUploadShelfRefresh(cache, refreshSummary);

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
            describeMessage("navigation:dashboard.errors.homeNotice"),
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
  const collectionCounts = useMemo(
    () => buildMobileCollectionCounts(sourceSummary),
    [sourceSummary],
  );
  const collections = useMemo(
    () =>
      enabledCollectionIds
        .filter((id) => collectionCounts[id] > 0)
        .map((id) => ({
          id,
          count: collectionCounts[id],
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
        })),
    [collectionCounts, t, enabledCollectionIds],
  );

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

  // A taller panel can clamp the last collection to a much smaller offset.
  // Only follow the tail after a user scroll to the actual end, never from
  // a layout/clamp event. A new drag detaches the native marker immediately.
  const [endGesture, setEndGesture] = useState<number | null>(null);
  const releaseEnd = useCallback(() => setEndGesture(null), []);
  const captureEnd = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } =
        event.nativeEvent;
      const end = contentSize.height - layoutMeasurement.height;
      setEndGesture(
        end > 1 && contentOffset.y >= end - 1 ? event.timeStamp : null,
      );
    },
    [],
  );

  const openPath = useCallback(
    (path: string, origin = "nav", libraryEntry?: number, cover?: string) => {
      let mobilePath =
        origin === "continue_card" ? mapBackendRouteToMobile(path) : path;
      // Reuse the already admitted Continue cover, never a raw URL or
      // another episode's artwork. Preserve source and resume parameters.
      if (
        Platform.OS === "ios" &&
        cover &&
        mobilePath.startsWith("/podcast/player?")
      ) {
        const episodeId = Number(
          new URLSearchParams(mobilePath.split("?")[1]).get("episodeId"),
        );
        if (Number.isSafeInteger(episodeId) && episodeId > 0) {
          const preview = preparePodcastArtworkPreview(episodeId, cover);
          if (preview) mobilePath += `&artworkPreview=${preview}`;
        }
      }
      if (origin === "continue_card" && mobilePath.startsWith("/reading/")) {
        const separator = mobilePath.includes("?") ? "&" : "?";
        mobilePath = `${mobilePath}${separator}resume=1&resume_nonce=${Date.now()}`;
      }
      if (mobilePath.startsWith("/reading/")) {
        markReadingPreviewNavigationStart(
          origin === "continue_card" ? "continue_card" : "nav",
        );
      }
      const href =
        libraryEntry === undefined
          ? mobilePath
          : `${mobilePath}${mobilePath.includes("?") ? "&" : "?"}libraryEntry=${libraryEntry}`;
      router.push(href as never);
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
      let navigating = false;
      try {
        const playback = audiobookPlaybackService.getSnapshot();
        if (Platform.OS === "ios") {
          setOpeningAudiobook?.(
            playback.activeBookId === bookId ? null : bookId,
          );
        }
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
        navigating = true;
      } catch (error) {
        if (intent !== playIntent.current || !isCurrent()) return;
        reportMobileActionFailure(error, {
          operation: "audiobook.home.resume",
        });
        showNativeNotice({
          message: t("player:errors.playAudio"),
          tone: "warning",
          dedupeKey: `audiobook-home-resume-${bookId}`,
        });
      } finally {
        if (intent === playIntent.current) {
          if (!navigating) setOpeningAudiobook?.(null);
          resumeInFlight.current = null;
          setResolvingAudiobookId(null);
        }
      }
    },
    [router, setOpeningAudiobook, t],
  );

  const openCollection = useCallback(
    (collectionId: CollectionId) => {
      if (collectionId === "reading")
        markStartupPhase("books-navigation-press", false);
      playMobileHaptic("selection");
      // A second press is a new entry command, even if Library still holds
      // the same category param after the learner manually changed shelves.
      const entry = collectionId === "podcast" ? undefined : ++nextLibraryEntry;
      openPath(COLLECTION_HUB_PATHS[collectionId], "collection_card", entry);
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

  const openSource = useCallback(
    (source: SourceCard) => {
      if (source.isProblem) {
        openCollection(source.collectionId);
        return;
      }

      let path: string | undefined;
      switch (source.sourceType) {
        case "epub":
          path = mobileRoutes.readingIndex({ book_id: source.itemId });
          break;
        case "audiobook":
          void resumeAudiobook(source.itemId);
          break;
        case "podcast":
          path = mobileRoutes.podcastFeed(source.itemId);
          break;
        case "comic":
          path = mobileRoutes.comicReader(source.itemId);
          break;
        case "pdf":
          path = mobileRoutes.pdfReader(source.itemId);
          break;
      }
      if (path) openPath(path, "source_card");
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
  // A restricted read can still have complete coverage but no admitted value.
  const completeContinue =
    continueQuery.coverage === "complete" ? continueQuery.value : undefined;
  const isNoHistoryAndAllSourcesEmpty =
    hasSourceData &&
    !!completeContinue &&
    isNavFullyEmpty({
      continueItemsCount: completeContinue.items.length,
      collectionCounts,
    });
  const {
    step: setupStep,
    bookAdded,
    save: saveSetup,
    isRevisiting,
  } = useHomeSetup({
    scope,
    isEmpty: isNavScreenFocused && isNoHistoryAndAllSourcesEmpty,
  });
  const retainDashboard =
    Platform.OS === "android" &&
    hasSourceData &&
    !!completeContinue &&
    !setupStep &&
    !refreshingSetupSources &&
    (continueItems.length > 0 || collections.length > 0);
  useEffect(() => {
    onDashboardState(hasHomeData, retainDashboard);
  }, [hasHomeData, onDashboardState, retainDashboard]);
  const aiConsent = useAiConsent(
    Boolean(isNavScreenFocused && setupStep && setupStep !== "intro"),
    "onboarding",
  );
  const offerConsent = !aiConsent.data || aiConsent.data.choices.length > 0;
  const markSetupBookReady = useCallback(
    () => saveSetup("podcasts-with-book"),
    [saveSetup],
  );
  const exitSetupReplay = useCallback(() => saveSetup("complete"), [saveSetup]);
  const waitingForSetupSources =
    refreshingSetupSources && isNoHistoryAndAllSourcesEmpty;
  const finishSetup = () => {
    setRefreshingSetupSources(true);
    saveSetup("complete");
    void retryHomeRead(refreshSummary).finally(() =>
      setRefreshingSetupSources(false),
    );
  };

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
  const bookHide = useContinueBookHide(isNavScreenFocused && isAppFocused);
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

  const hasContinue = continueItems.length > 0;
  const showEmptyHome =
    !!scope &&
    hasSourceData &&
    !!completeContinue &&
    !hasContinue &&
    collections.length === 0 &&
    !refreshingSetupSources;
  const showOfflineRecovery =
    !sourceSummary && !isOnline && !error && !homeSourcesError;
  const settingsButton =
    Platform.OS !== "web" ? (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={t("navigation:tabs.settings")}
        className="h-11 w-11 shrink-0 items-center justify-center -me-2"
        testID="mobile-home-settings"
        onPress={() => router.push(mobileRoutes.tabSettings() as never)}
      >
        <Settings size={22} color={colors.text.primary} />
      </TouchableOpacity>
    ) : null;
  const lookupShortcut = {
    accessibilityActions: [
      { name: "lookup", label: t("dictionary:lookup.open") },
    ],
    onAccessibilityAction: ({ nativeEvent }: AccessibilityActionEvent) => {
      if (nativeEvent.actionName === "lookup") lookup.open();
    },
  };
  const firstHeading = (title: string) => (
    <View className="mb-2 min-h-11 flex-row items-center gap-2">
      <View className="min-w-0 flex-1 items-start">
        <Text
          accessibilityRole="header"
          {...lookupShortcut}
          className="text-text-primary text-xl font-bold tracking-tight"
        >
          {title}
        </Text>
      </View>
      {settingsButton}
    </View>
  );

  const dashboardStatus = loading ? (
    <NavHomeLoadingSkeleton
      contentWidth={contentWidth}
      continueCardWidth={continueCardWidth}
    />
  ) : error ? (
    <>
      <HomeReadRecovery
        message={t("navigation:dashboard.errors.homeReadFailed")}
        label={t("common:actions.retry")}
        testID="mobile-home-read-recovery"
        onRetry={() => void retryHomeRead(refetchContinue, refreshSummary)}
        trailingAction={settingsButton}
      />
      {!isOnline ? downloadsRecoveryAction : null}
    </>
  ) : null;

  if (setupStep === "intro") return <Redirect href={mobileRoutes.welcome()} />;

  if (setupStep) {
    return (
      <HomeSetupGuide
        step={setupStep}
        totalSteps={offerConsent || setupStep === "ai-consent" ? 3 : 2}
        consent={aiConsent}
        active={isNavScreenFocused}
        bookAdded={bookAdded}
        hasBook={collectionCounts.reading > 0}
        hasPodcast={collectionCounts.podcast > 0}
        onStep={saveSetup}
        onBookReady={markSetupBookReady}
        onFinish={finishSetup}
        onExit={isRevisiting ? exitSetupReplay : undefined}
      />
    );
  }

  return (
    <MobileTabScreen testID="mobile-home-screen" avoidBottomTabs>
      <MobileNavBackdrop />
      {/* Padding on the iOS scroller itself can shift both gutters to the
          left in RTL. Bound the viewport before the scroll origin is applied. */}
      <View
        style={styles.body}
        className={Platform.OS === "ios" ? "px-5" : undefined}
        onTouchStart={bookHide.cancel}
        onTouchCancel={bookHide.cancel}
      >
        <GestureDetector gesture={lookup.gesture}>
          <Reanimated.ScrollView
            onScroll={lookup.onScroll}
            onScrollBeginDrag={() => {
              bookHide.cancel();
              if (canAnchorViewport) releaseEnd();
            }}
            onScrollToTop={canAnchorViewport ? releaseEnd : undefined}
            onScrollEndDrag={canAnchorViewport ? captureEnd : undefined}
            onMomentumScrollEnd={canAnchorViewport ? captureEnd : undefined}
            scrollEventThrottle={16}
            testID="mobile-home-scroll"
            className={
              Platform.OS === "ios"
                ? "relative flex-1 pt-2"
                : "relative flex-1 px-5 pt-2"
            }
            style={surfaces.pageBackground}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[
              bounded
                ? { paddingBottom: 16 }
                : dockHeight
                  ? {
                      paddingBottom: Math.max(
                        HOME_SCROLL_BOTTOM_PADDING,
                        dockHeight + 16,
                      ),
                    }
                  : styles.scrollContent,
              showEmptyHome && styles.fillEmpty,
            ]}
          >
            {dashboardStatus}

            {showOfflineRecovery ? (
              <View
                className="bg-surface-card border border-border-default rounded-2xl p-4 mt-2"
                style={nativeWindFallbacks.borderDefault}
                testID="mobile-home-offline-recovery"
              >
                <View className="flex-row items-center gap-2">
                  <Text className="flex-1 text-text-muted text-sm">
                    {t("errors:connection.message")}
                  </Text>
                  {!hasContinue ? settingsButton : null}
                </View>
                {downloadsRecoveryAction}
              </View>
            ) : null}

            {!loading && !error ? (
              <>
                <View style={showEmptyHome ? styles.fillEmpty : undefined}>
                  {continueError ? (
                    <HomeReadRecovery
                      message={t(
                        "navigation:dashboard.errors.recentActivityReadFailed",
                      )}
                      label={t("common:actions.retry")}
                      testID="mobile-home-continue-error"
                      onRetry={() => void retryHomeRead(refetchContinue)}
                      trailingAction={
                        collections.length === 0 &&
                        !homeSourcesError &&
                        !showOfflineRecovery
                          ? settingsButton
                          : null
                      }
                    />
                  ) : continueLoading ? (
                    <View
                      testID="mobile-home-continue-loading"
                      style={[
                        styles.continueLoadingFrame,
                        { minHeight: continueCardWidth * 1.5 + 48 },
                      ]}
                    >
                      <ActivityIndicator
                        accessibilityLabel={t("common:status.loading")}
                        color={colors.text.primary}
                      />
                    </View>
                  ) : !hasContinue ? (
                    showEmptyHome ? (
                      <>
                        {firstHeading(
                          t("navigation:dashboard.home.allEmptyTitle"),
                        )}
                        <HomeEmptyShowcase
                          availableWidth={contentWidth}
                          availableHeight={
                            viewportHeight -
                            HOME_SCROLL_BOTTOM_PADDING -
                            EMPTY_HOME_CHROME_HEIGHT
                          }
                          active={isNavScreenFocused && isAppFocused}
                          onOpenGuide={() =>
                            router.push(mobileRoutes.welcome())
                          }
                        />
                      </>
                    ) : null
                  ) : (
                    <>
                      {firstHeading(
                        t("navigation:dashboard.home.continueTitle"),
                      )}
                      <ScrollView
                        horizontal
                        testID="mobile-home-continue-rail"
                        onScrollBeginDrag={bookHide.cancel}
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
                          const { press, button } = bookHide.forCard(
                            item,
                            record,
                            () => {
                              if (record?.mode === "audiobook_casual")
                                void resumeAudiobook(record.content_id);
                              else
                                openPath(
                                  item.path,
                                  "continue_card",
                                  undefined,
                                  item.coverImage,
                                );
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
                            },
                          );
                          return (
                            <View
                              key={item.id}
                              style={[
                                styles.continueCardSlot,
                                continueCardLayoutStyles.slots.get(item.id),
                              ]}
                            >
                              <StyledPressable
                                accessible
                                accessibilityRole="button"
                                style={({ pressed }) =>
                                  pressed && styles.continuePressed
                                }
                                disabled={
                                  resolvingAudiobookId === record?.content_id
                                }
                                {...press}
                              >
                                <View style={continueCardLayoutStyles.content}>
                                  <StackedContinueCardMobile
                                    item={item}
                                    isActive={isNavScreenFocused}
                                    hideRevealed={Boolean(button)}
                                    recyclingKey={item.id}
                                    resolveCoverUri={continueCoverUri}
                                    toneIndex={index + 1}
                                  />
                                  <ContinueCardCopyMobile item={item} />
                                </View>
                              </StyledPressable>
                              {button ? (
                                <ContinueBookHideButton
                                  {...button}
                                  item={item}
                                  width={continueCardWidth}
                                />
                              ) : null}
                            </View>
                          );
                        })}
                      </ScrollView>
                    </>
                  )}
                </View>

                <View>
                  {homeSourcesLoading || waitingForSetupSources ? (
                    <NavHomeCollectionLoadingSkeleton />
                  ) : homeSourcesError ? (
                    <>
                      <HomeReadRecovery
                        message={formatSourcesFailureMessage(homeSourcesError)}
                        label={t("navigation:dashboard.actions.retrySources")}
                        testID="mobile-home-sources-error"
                        onRetry={() => void retryHomeRead(refreshSummary)}
                        trailingAction={!hasContinue ? settingsButton : null}
                      />
                      {!isOnline ? downloadsRecoveryAction : null}
                    </>
                  ) : (
                    <View
                      className={hasContinue ? "mt-4" : undefined}
                      testID="mobile-home-collections"
                    >
                      {collections.map((collection, index) => {
                        const sourceList = homePreviewSources[collection.id];
                        const isFirstRow = !hasContinue && index === 0;
                        const sectionSettings =
                          isFirstRow && !continueLoading
                            ? settingsButton
                            : null;
                        return (
                          <View
                            key={collection.id}
                            className={
                              isFirstRow
                                ? "pb-4"
                                : "border-t border-border-default pb-4 pt-2"
                            }
                            style={
                              isFirstRow
                                ? undefined
                                : nativeWindFallbacks.borderDefault
                            }
                            testID={`mobile-home-collection-strip-${collection.id}`}
                          >
                            <View className="mb-2 flex-row items-center gap-2">
                              <TouchableOpacity
                                activeOpacity={0.76}
                                accessibilityRole="button"
                                accessibilityLabel={t(
                                  "navigation:dashboard.a11y.openCollection",
                                  { title: collection.title },
                                )}
                                {...(isFirstRow ? lookupShortcut : undefined)}
                                className="min-h-11 flex-1 flex-row items-center justify-between gap-3"
                                testID={`mobile-home-collection-header-${collection.id}`}
                                onPress={() => openCollection(collection.id)}
                              >
                                <View className="min-w-0 flex-1 flex-row items-center gap-1">
                                  <Text
                                    className={
                                      sectionSettings
                                        ? "shrink text-text-primary text-xl font-bold"
                                        : "shrink text-text-primary text-base font-bold"
                                    }
                                    numberOfLines={1}
                                  >
                                    {collection.title}
                                  </Text>
                                  {sectionSettings ? (
                                    <ForwardChevronIcon
                                      size={16}
                                      color={colors.text.muted}
                                    />
                                  ) : null}
                                </View>
                                {!sectionSettings ? (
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
                                ) : null}
                              </TouchableOpacity>
                              {sectionSettings}
                            </View>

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
                            ) : null}
                          </View>
                        );
                      })}
                    </View>
                  )}
                </View>
              </>
            ) : null}
            {ReadingAnchor && isNavScreenFocused && endGesture !== null && (
              <ReadingAnchor
                key={endGesture}
                followViewport
                pointerEvents="none"
                accessible={false}
                style={{ position: "absolute", width: 1, height: 1 }}
              />
            )}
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
