import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  ActivityIndicator,
  InteractionManager,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import {
  useFocusEffect,
  useLocalSearchParams,
  useRouter,
} from "expo-router";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Reanimated, {
  useAnimatedProps,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";
import { LegendList } from "@legendapp/list/react-native";
import { useQueryClient } from "@tanstack/react-query";
import { authService, readingApi, sourcesApi } from "@lumoralingo/api";
import { useCurrentUser } from "@lumoralingo/store";
import {
  hasSentenceStudyCapableUnits,
  selectSentenceStudyResumeSourceId,
  pickRandomPreviewSources,
  releaseQueuedProtectedCovers,
  subscribeContentProgressChanged,
} from "@lumoralingo/shared";
import { getActiveMobilePersistenceScope } from "../../../lib/persistenceScope";
import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { mobileRoutes } from "../../../navigation/routes";
import {
  mobileNavQueryKeys,
  useMobileNavContinueQuery,
  useMobileNavCollectionSourcesQuery,
  useMobileNavSourceSummaryQuery,
} from "../queries";
import { useRefreshDashboardOnFocus } from "../useRefreshDashboardOnFocus";
import { useNavBackHandler } from "../useNavBackHandler";
import {
  getNoHistoryPrimaryPath,
  isNavFullyEmpty,
  isProtectedAssetUrl,
  PODCAST_SOURCE_ENTRY_PATH,
  resolveAssetUrl,
  withAuthNonce,
} from "../../../utils/navHelpers";
import {
  CoverCard,
  NoHistoryTaskHero,
  type NoHistoryTaskHeroAction,
  SectionHeader,
} from "../../../components/nav/NavCards";
import { MobileNavBackdrop } from "../../../components/nav/MobileNavBackdrop";
import { mobileCollectionRenderers } from "../collectionRenderers";
import {
  NAV_SOURCE_GRID_COLUMN_GAP,
  NavSourceGrid,
} from "../components/NavSourceGrid";
import {
  NavHomeCollectionLoadingSkeleton,
  NavHomeLoadingSkeleton,
} from "../components/NavHomeSkeleton";
import { NavHomeEntrance } from "../components/NavHomeEntrance";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { surfaceStyles } from "../../../styles/surfaces";
import { colorTokens } from "../../../styles/tokens";
import { cacheProtectedCovers } from "../navCoverCache";
import {
  COLLECTION_META,
  type CollectionId,
  type ContinueItem,
  type DashboardView,
  type EpubDetail,
  type EpubUnitsWithStatusResponse,
  type LearningMode,
  type SourceCard,
  type UnitItem,
} from "../navTypes";
import {
  buildCollectionSources,
  buildContinueItems,
  buildMobileCollectionCounts,
  buildSourceSummaryPreviewSources,
  buildSourceModes,
  shouldRefreshContinueForProgressSource,
  shouldShowSourceLoadingState,
} from "../navDashboardBuilders";
import {
  ArrowLeft,
  ArrowRight,
  Download,
  ListMusic,
  ScanText,
  Search,
} from "lucide-react-native";
import {
  getComicOcrItemJob,
  startComicOcrItemJob,
  type ContentOcrJobResponse,
} from "../../visual-reading/comicApi";
import {
  getOcrJobLabel,
  isActiveOcrJob,
} from "../../visual-reading/comicOcrJobState";
import {
  coverOverlayActionIconColor,
  coverOverlayActionIconSize,
  coverOverlayActionStyles,
} from "../../sources/coverOverlayActionStyles";

const COLOR_ICON_PRIMARY = colorTokens.text.primary;
const COLOR_ICON_MUTED = colorTokens.text.secondary;
const COLOR_ICON_SUBTLE = colorTokens.text.muted;
const COLLECTION_PULL_ENTER_THRESHOLD = 56;
const COLLECTION_PULL_MAX_OFFSET = 72;
const COLLECTION_PULL_RING_SIZE = 46;
const COLLECTION_PULL_RING_RADIUS = 19;
const COLLECTION_PULL_RING_CIRCUMFERENCE =
  2 * Math.PI * COLLECTION_PULL_RING_RADIUS;
const HOME_COLLECTION_RAIL_DRAW_DISTANCE = 160;
const HOME_COLLECTION_RAIL_GAP = 12;
const HOME_COLLECTION_RAIL_TEXT_HEIGHT = 60;
const HOME_COLLECTION_SOURCE_CARD_MAX_WIDTH = 132;
const HOME_COLLECTION_SOURCE_CARD_SCALE = 0.85;
const AnimatedCircle = Reanimated.createAnimatedComponent(Circle);

const COLLECTION_EMPTY_META: Record<
  CollectionId,
  {
    setupDescription: string;
    setupActionLabel: string;
    setupPath: string;
    browseActionLabel: string;
    browseDescription: (count: number) => string;
    heroLabel: string;
  }
> = {
  reading: {
    setupDescription:
      "Add an EPUB or reading source to start reading and sentence study.",
    setupActionLabel: "Open Sources",
    setupPath: mobileRoutes.tabSources({ tab: "library" }),
    browseActionLabel: "Browse all Reading Sources",
    browseDescription: (count) =>
      `${count} ${count === 1 ? "source" : "sources"} available.`,
    heroLabel: "Choose Reading Source",
  },
  podcast: {
    setupDescription:
      "Find a podcast channel for normal or intensive listening.",
    setupActionLabel: "Find Podcasts",
    setupPath: mobileRoutes.podcastSearchTab(),
    browseActionLabel: "Open Podcast Hub",
    browseDescription: (count) =>
      `${count} ${count === 1 ? "source" : "sources"} available.`,
    heroLabel: "Open Podcast Hub",
  },
  audiobook: {
    setupDescription:
      "Add an audiobook to listen casually or study with subtitles.",
    setupActionLabel: "Open Sources",
    setupPath: mobileRoutes.tabSources({ tab: "library" }),
    browseActionLabel: "Browse all Audiobooks",
    browseDescription: (count) =>
      `${count} ${count === 1 ? "source" : "sources"} available.`,
    heroLabel: "Choose Audiobook",
  },
  "visual-reading": {
    setupDescription:
      "Add PDFs, comics, or image-page EPUBs for visual reading.",
    setupActionLabel: "Open Visual Reading",
    setupPath: mobileRoutes.visualReadingLibrary(),
    browseActionLabel: "Open Visual Reading",
    browseDescription: (count) =>
      `${count} ${count === 1 ? "source" : "sources"} available.`,
    heroLabel: "Open Visual Reading",
  },
};

const getComicOcrSourceId = (source: SourceCard) => `comic:${source.itemId}:0`;
const getSourceCardKey = (source: SourceCard) => source.id;

const navScreenStyles = StyleSheet.create({
  collectionListContent: {
    paddingHorizontal: 20,
    paddingTop: 28,
  },
  homeCollectionRailContent: {
    paddingLeft: 0,
    paddingRight: 20,
  },
  homeCollectionRailList: {
    marginTop: 16,
  },
  homeCollectionRailSeparator: {
    width: HOME_COLLECTION_RAIL_GAP,
  },
  scrollContent: {
    paddingBottom: 120,
  },
  sourceCoverActionButton: {
    ...coverOverlayActionStyles.actionButton,
  },
  sourceCoverStatusBadge: {
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.default,
    borderRadius: 999,
    borderWidth: 1,
    bottom: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    position: "absolute",
    right: 8,
    zIndex: 5,
  },
  sourceCoverStatusText: {
    color: colorTokens.text.secondary,
    fontSize: 10,
    fontWeight: "800",
    textTransform: "uppercase",
  },
  collectionPullAffordance: {
    alignItems: "center",
    height: COLLECTION_PULL_RING_SIZE,
    justifyContent: "center",
    position: "absolute",
    right: 12,
    top: 68,
    width: COLLECTION_PULL_RING_SIZE,
    zIndex: 8,
  },
  collectionPullButton: {
    alignItems: "center",
    backgroundColor: colorTokens.action.primaryBg,
    borderColor: colorTokens.border.default,
    borderRadius: 999,
    borderWidth: 1,
    height: 38,
    justifyContent: "center",
    width: 38,
  },
  collectionPullProgressRing: {
    height: COLLECTION_PULL_RING_SIZE,
    position: "absolute",
    width: COLLECTION_PULL_RING_SIZE,
  },
  podcastHubHint: {
    alignItems: "center",
    backgroundColor: colorTokens.surface.card,
    borderColor: colorTokens.border.default,
    borderRadius: 999,
    borderWidth: 1,
    height: 24,
    justifyContent: "center",
    width: 24,
  },
});

function PodcastHubHints({ testID }: { testID: string }) {
  return (
    <View className="flex-row items-center gap-1" testID={testID}>
      <View style={navScreenStyles.podcastHubHint}>
        <Search size={12} color={COLOR_ICON_SUBTLE} />
      </View>
      <View style={navScreenStyles.podcastHubHint}>
        <Download size={12} color={COLOR_ICON_SUBTLE} />
      </View>
      <View style={navScreenStyles.podcastHubHint}>
        <ListMusic size={12} color={COLOR_ICON_SUBTLE} />
      </View>
    </View>
  );
}

function HomeCollectionRailSeparator() {
  return <View style={navScreenStyles.homeCollectionRailSeparator} />;
}

const deferNavSideEffect = (callback: () => void) => {
  const run = () => setTimeout(callback, 0);
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(run);
    return;
  }
  run();
};

const findSourceCardById = (
  sources: SourceCard[],
  sourceId: string | null,
): SourceCard | null => {
  if (!sourceId) return null;
  const exact = sources.find((item) => item.id === sourceId);
  if (exact) return exact;

  const sourceIdParts = sourceId.split(":");
  const rawSourceType = sourceIdParts[0];
  const fallbackItemId =
    rawSourceType === "comic"
      ? sourceId.slice("comic:".length)
      : sourceIdParts.slice(2).join(":");

  if (!fallbackItemId) return null;
  return (
    sources.find(
      (item) =>
        item.sourceType === rawSourceType && item.itemId === fallbackItemId,
    ) || null
  );
};

const parseRouteCollectionId = (
  value: string | string[] | undefined,
): Exclude<CollectionId, "podcast"> | null => {
  const text = Array.isArray(value) ? value[0] : value;
  if (text === "reading" || text === "audiobook" || text === "visual-reading") {
    return text;
  }
  return null;
};

type HomeCollectionRailProps = {
  collectionId: CollectionId;
  imageAuthToken: string | null;
  onEnterCollection: (collectionId: CollectionId) => void;
  onOpenSource: (source: SourceCard) => void;
  resolveRenderCoverUri: (uri?: string | null) => string | null;
  sourceCardWidth: number;
  sources: SourceCard[];
};

const HomeCollectionRail = memo(function HomeCollectionRail({
  collectionId,
  imageAuthToken,
  onEnterCollection,
  onOpenSource,
  resolveRenderCoverUri,
  sourceCardWidth,
  sources,
}: HomeCollectionRailProps) {
  const railX = useSharedValue(0);
  const railContentWidth = useSharedValue(0);
  const railViewportWidth = useSharedValue(0);
  const edgePullStartTranslationX = useSharedValue(Number.NaN);
  const pullOffset = useSharedValue(0);
  const pullReady = useSharedValue(false);
  const railItemWidth = Math.round(
    Math.min(HOME_COLLECTION_SOURCE_CARD_MAX_WIDTH, sourceCardWidth) *
      HOME_COLLECTION_SOURCE_CARD_SCALE,
  );
  const railItemStyle = useMemo(
    () => ({ width: railItemWidth }),
    [railItemWidth],
  );
  const railListStyle = useMemo(
    () => [
      navScreenStyles.homeCollectionRailList,
      {
        height:
          Math.ceil(railItemWidth / (2 / 3)) +
          HOME_COLLECTION_RAIL_TEXT_HEIGHT,
      },
    ],
    [railItemWidth],
  );

  const resetPull = useCallback(() => {
    edgePullStartTranslationX.value = Number.NaN;
    pullOffset.value = withTiming(0, { duration: 140 });
    pullReady.value = false;
  }, [edgePullStartTranslationX, pullOffset, pullReady]);

  const handleRailScroll = useCallback(
    (event: NativeSyntheticEvent<NativeScrollEvent>) => {
      railX.value = event.nativeEvent.contentOffset.x;
      railContentWidth.value = event.nativeEvent.contentSize.width;
      railViewportWidth.value = event.nativeEvent.layoutMeasurement.width;
    },
    [railContentWidth, railViewportWidth, railX],
  );
  const handleRailLayout = useCallback(
    (event: LayoutChangeEvent) => {
      railViewportWidth.value = event.nativeEvent.layout.width;
    },
    [railViewportWidth],
  );
  const handleRailContentSizeChange = useCallback(
    (width: number) => {
      railContentWidth.value = width;
    },
    [railContentWidth],
  );

  const renderSource = useCallback(
    ({ item: source }: { item: SourceCard }) => (
      <View style={railItemStyle}>
        <TouchableOpacity
          accessibilityLabel={`Open ${source.title}`}
          accessibilityRole="button"
          activeOpacity={0.78}
          onPress={() => onOpenSource(source)}
        >
          <CoverCard
            title={source.title}
            subtitle={source.subtitle}
            coverGlyph={source.coverGlyph}
            coverImage={resolveRenderCoverUri(source.coverImage)}
            imageAuthToken={imageAuthToken}
            toneIndex={source.toneIndex}
            typeLabel={
              source.sourceType === "epub"
                ? "EPUB"
                : source.sourceType.toUpperCase()
            }
            problemLabel={source.isProblem ? "FAILED" : undefined}
            recyclingKey={source.id}
            showBorder={false}
          />
          <View className="mt-2 min-h-[44px]">
            <Text
              className="text-text-primary text-xs font-bold"
              numberOfLines={2}
            >
              {source.title}
            </Text>
            <Text
              className="text-text-muted text-[11px] mt-0.5"
              numberOfLines={1}
            >
              {source.subtitle}
            </Text>
          </View>
        </TouchableOpacity>
      </View>
    ),
    [
      imageAuthToken,
      onOpenSource,
      railItemStyle,
      resolveRenderCoverUri,
    ],
  );

  const railGesture = useMemo(
    () =>
      Gesture.Simultaneous(
        Gesture.Native(),
        Gesture.Pan()
          .activeOffsetX([-8, 8])
          .failOffsetY([-28, 28])
          .onBegin(() => {
            const atRightEdge =
              railContentWidth.value > 0 &&
              railViewportWidth.value > 0 &&
              (railContentWidth.value <= railViewportWidth.value + 2 ||
                railX.value + railViewportWidth.value >=
                  railContentWidth.value - 2);
            edgePullStartTranslationX.value = atRightEdge ? 0 : Number.NaN;
          })
          .onUpdate((event) => {
            const atRightEdge =
              railContentWidth.value > 0 &&
              railViewportWidth.value > 0 &&
              (railContentWidth.value <= railViewportWidth.value + 2 ||
                railX.value + railViewportWidth.value >=
                  railContentWidth.value - 2);
            if (!atRightEdge) {
              edgePullStartTranslationX.value = Number.NaN;
              pullOffset.value = 0;
              pullReady.value = false;
              return;
            }

            if (Number.isNaN(edgePullStartTranslationX.value)) {
              edgePullStartTranslationX.value = event.translationX;
            }

            const pullDistance = Math.max(
              0,
              edgePullStartTranslationX.value - event.translationX,
            );
            if (
              pullDistance <= 8 ||
              Math.abs(event.translationY) > pullDistance
            ) {
              pullOffset.value = 0;
              pullReady.value = false;
              return;
            }

            const nextOffset = Math.min(
              COLLECTION_PULL_MAX_OFFSET,
              pullDistance * 0.55,
            );
            pullOffset.value = nextOffset;
            pullReady.value = nextOffset >= COLLECTION_PULL_ENTER_THRESHOLD;
          })
          .onEnd((_event, success) => {
            if (success && pullReady.value) {
              runOnJS(onEnterCollection)(collectionId);
            }
            edgePullStartTranslationX.value = Number.NaN;
            pullOffset.value = withTiming(0, { duration: 140 });
            pullReady.value = false;
          })
          .onFinalize(() => {
            edgePullStartTranslationX.value = Number.NaN;
            pullOffset.value = withTiming(0, { duration: 140 });
            pullReady.value = false;
          }),
      ),
    [
      edgePullStartTranslationX,
      collectionId,
      onEnterCollection,
      pullOffset,
      pullReady,
      railContentWidth,
      railViewportWidth,
      railX,
    ],
  );

  const pullAffordanceStyle = useAnimatedStyle(() => {
    const progress = Math.min(
      1,
      pullOffset.value / COLLECTION_PULL_ENTER_THRESHOLD,
    );
    return {
      opacity: pullOffset.value > 0 ? 0.35 + progress * 0.65 : 0,
      transform: [
        { translateX: -pullOffset.value * 0.18 },
        { scale: 0.92 + progress * 0.12 },
      ] as const,
    };
  });

  const pullProgressRingProps = useAnimatedProps(() => {
    const progress = Math.min(
      1,
      pullOffset.value / COLLECTION_PULL_ENTER_THRESHOLD,
    );
    return {
      opacity: pullOffset.value > 0 ? 1 : 0,
      strokeDashoffset: COLLECTION_PULL_RING_CIRCUMFERENCE * (1 - progress),
    };
  });

  return (
    <View
      className="relative"
      testID={`mobile-home-collection-rail-shell-${collectionId}`}
    >
      <GestureDetector gesture={railGesture}>
        <LegendList
          data={sources}
          horizontal
          keyExtractor={getSourceCardKey}
          renderItem={renderSource}
          recycleItems
          maintainVisibleContentPosition={false}
          drawDistance={HOME_COLLECTION_RAIL_DRAW_DISTANCE}
          estimatedItemSize={railItemWidth + HOME_COLLECTION_RAIL_GAP}
          ItemSeparatorComponent={HomeCollectionRailSeparator}
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={navScreenStyles.homeCollectionRailContent}
          style={railListStyle}
          testID={`mobile-home-collection-rail-${collectionId}`}
          scrollEventThrottle={16}
          onScroll={handleRailScroll}
          onLayout={handleRailLayout}
          onContentSizeChange={handleRailContentSizeChange}
          onTouchCancel={resetPull}
        />
      </GestureDetector>
      <Reanimated.View
        accessibilityState={{ selected: false }}
        testID={`mobile-home-collection-pull-affordance-${collectionId}`}
        style={[navScreenStyles.collectionPullAffordance, pullAffordanceStyle]}
      >
        <Svg
          height={COLLECTION_PULL_RING_SIZE}
          pointerEvents="none"
          style={navScreenStyles.collectionPullProgressRing}
          viewBox={`0 0 ${COLLECTION_PULL_RING_SIZE} ${COLLECTION_PULL_RING_SIZE}`}
          width={COLLECTION_PULL_RING_SIZE}
        >
          <Circle
            cx={COLLECTION_PULL_RING_SIZE / 2}
            cy={COLLECTION_PULL_RING_SIZE / 2}
            fill="none"
            r={COLLECTION_PULL_RING_RADIUS}
            stroke="rgba(15, 23, 42, 0.28)"
            strokeWidth={3}
          />
          <AnimatedCircle
            animatedProps={pullProgressRingProps}
            cx={COLLECTION_PULL_RING_SIZE / 2}
            cy={COLLECTION_PULL_RING_SIZE / 2}
            fill="none"
            r={COLLECTION_PULL_RING_RADIUS}
            stroke={colorTokens.action.primaryBg}
            strokeDasharray={COLLECTION_PULL_RING_CIRCUMFERENCE}
            strokeLinecap="round"
            strokeWidth={3}
            testID={`mobile-home-collection-pull-progress-ring-${collectionId}`}
            transform={`rotate(-90 ${COLLECTION_PULL_RING_SIZE / 2} ${COLLECTION_PULL_RING_SIZE / 2})`}
          />
        </Svg>
        <View style={navScreenStyles.collectionPullButton}>
          <ArrowRight size={20} color={colorTokens.text.inverse} />
        </View>
      </Reanimated.View>
    </View>
  );
});

export default function NavScreen() {
  const router = useRouter();
  const queryClient = useQueryClient();
  const routeParams = useLocalSearchParams<{
    collection?: string | string[];
  }>();
  const currentUser = useCurrentUser();
  const { width: viewportWidth } = useWindowDimensions();

  const contentWidth = Math.max(280, viewportWidth - 32);
  const continueCardWidth = Math.min(182, Math.max(150, contentWidth * 0.46));
  const sourceCardWidth = Math.max(
    120,
    (contentWidth - NAV_SOURCE_GRID_COLUMN_GAP) / 2,
  );
  const modeCardWidth =
    viewportWidth >= 420 ? Math.max(120, (contentWidth - 8) / 2) : contentWidth;

  const [view, setView] = useState<DashboardView>("home");
  const [activeCollectionId, setActiveCollectionId] =
    useState<CollectionId | null>(null);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);

  const [epubDetails, setEpubDetails] = useState<Record<string, EpubDetail>>(
    {},
  );
  const epubDetailRequestsRef = useRef<Set<string>>(new Set());
  const [imageAuthToken, setImageAuthToken] = useState<string | null>(null);
  const [accountCacheScopeKey, setAccountCacheScopeKey] = useState<
    string | null
  >(null);
  const [sourcePreviewRefreshKey, setSourcePreviewRefreshKey] = useState(0);
  const [protectedCoverUriMap, setProtectedCoverUriMap] = useState<
    Record<string, string>
  >({});
  const [ocrJobsBySourceId, setOcrJobsBySourceId] = useState<
    Record<string, ContentOcrJobResponse | null>
  >({});
  const [startingOcrSourceIds, setStartingOcrSourceIds] = useState<
    Record<string, boolean>
  >({});
  const failedProtectedCoverUrlsRef = useRef<Set<string>>(new Set());
  const protectedCoverQueuedRef = useRef<Set<string>>(new Set());
  const ocrJobRequestsInFlightRef = useRef(new Set<string>());
  const shouldAnimateHomeEntranceRef = useRef(true);
  const routeCollectionId = parseRouteCollectionId(routeParams.collection);

  useEffect(() => {
    trackScreenView("nav_dashboard", {
      dashboard_view: view,
      collection_id: activeCollectionId || undefined,
      source_id: activeSourceId || undefined,
    });
  }, [activeCollectionId, activeSourceId, view]);

  const refreshSourcePreviews = useCallback(() => {
    setSourcePreviewRefreshKey((value) => value + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setAccountCacheScopeKey(null);

    void (async () => {
      const scope = await getActiveMobilePersistenceScope();
      if (!cancelled) {
        setAccountCacheScopeKey(scope.scopeId);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentUser]);

  useEffect(() => {
    setView(routeCollectionId ? "collection" : "home");
    setActiveCollectionId(routeCollectionId);
    setActiveSourceId(null);
    setEpubDetails({});
    setProtectedCoverUriMap({});
    failedProtectedCoverUrlsRef.current.clear();
    protectedCoverQueuedRef.current.clear();
  }, [accountCacheScopeKey, routeCollectionId]);

  const refreshImageAuthToken = useCallback(async (): Promise<
    string | null
  > => {
    let token = await authService.getAccessToken();
    if (token && (await authService.isTokenExpired())) {
      try {
        await authService.refreshAccessToken();
        token = await authService.getAccessToken();
      } catch {
        token = null;
      }
    }
    return token;
  }, []);

  useEffect(() => {
    if (!accountCacheScopeKey) {
      setImageAuthToken(null);
      return;
    }

    let mounted = true;
    void (async () => {
      const token = await refreshImageAuthToken();
      if (!mounted) return;
      setImageAuthToken(token);
    })();
    return () => {
      mounted = false;
    };
  }, [accountCacheScopeKey, refreshImageAuthToken]);

  useEffect(() => {
    if (!accountCacheScopeKey) return;
    return authService.subscribeAccessToken((token) => {
      setImageAuthToken((current) => (current === token ? current : token));
    });
  }, [accountCacheScopeKey]);

  // Re-validate the cached image-auth token every time the nav screen regains
  // focus. Without this, returning from a long podcast playback session leaves
  // `imageAuthToken` holding an expired access token, which (a) makes the
  // inline `<Image>` fallback render 401s and (b) used to poison the prefetch
  // cache before navCoverCache became self-sourcing. Focus-driven refresh keeps
  // both render paths aligned with the rest of the API client.
  useFocusEffect(
    useCallback(() => {
      if (!accountCacheScopeKey) return;
      let cancelled = false;
      void (async () => {
        const token = await refreshImageAuthToken();
        if (cancelled) return;
        setImageAuthToken((prev) => (prev === token ? prev : token));
      })();
      return () => {
        cancelled = true;
      };
    }, [accountCacheScopeKey, refreshImageAuthToken]),
  );

  useEffect(() => {
    failedProtectedCoverUrlsRef.current.clear();
    protectedCoverQueuedRef.current.clear();
  }, [imageAuthToken]);

  const continueQuery = useMobileNavContinueQuery(accountCacheScopeKey);
  const sourceSummaryQuery =
    useMobileNavSourceSummaryQuery(accountCacheScopeKey);
  const activeCollectionQueryId =
    view === "collection" || view === "source" ? activeCollectionId : null;
  const sourcesQuery = useMobileNavCollectionSourcesQuery(
    accountCacheScopeKey,
    activeCollectionQueryId,
    Boolean(activeCollectionQueryId),
  );
  const { refetch: refetchContinue } = continueQuery;
  const refetchDashboardData = useCallback(() => {
    if (!accountCacheScopeKey) return;

    void queryClient.refetchQueries(
      {
        queryKey: mobileNavQueryKeys.base(accountCacheScopeKey),
        type: "active",
        stale: true,
      },
      { cancelRefetch: false },
    );
  }, [accountCacheScopeKey, queryClient]);

  useFocusEffect(
    useCallback(() => {
      if (!accountCacheScopeKey) return undefined;

      return subscribeContentProgressChanged((event) => {
        if (!shouldRefreshContinueForProgressSource(event.sourceType)) {
          return;
        }
        void refetchContinue();
      });
    }, [accountCacheScopeKey, refetchContinue]),
  );

  useRefreshDashboardOnFocus({
    enabled: Boolean(accountCacheScopeKey),
    refetch: refetchDashboardData,
  });

  const ensureEpubDetail = useCallback(
    async (bookId: string) => {
      if (epubDetails[bookId] || epubDetailRequestsRef.current.has(bookId)) {
        return;
      }

      epubDetailRequestsRef.current.add(bookId);
      setEpubDetails((prev) => {
        if (prev[bookId]) return prev;
        return {
          ...prev,
          [bookId]: {
            loading: true,
            resumeSourceId: null,
            resumeStudySourceId: null,
            hasSentenceStudyUnits: false,
            chapterCount: 0,
            studiedCount: 0,
          },
        };
      });

      try {
        const data = (await readingApi.getArticlesWithStatus(
          bookId,
        )) as EpubUnitsWithStatusResponse;

        const units = Array.isArray(data.units) ? data.units : [];
        const getProgressUpdatedAt = (unit: UnitItem) => {
          const value = unit.content_progress?.updated_at;
          if (!value) return 0;
          const time = Date.parse(value);
          return Number.isFinite(time) ? time : 0;
        };
        const withActivity = [...units].sort(
          (a, b) => getProgressUpdatedAt(b) - getProgressUpdatedAt(a),
        );

        const resumeSourceId = withActivity[0]?.source_id || null;
        const resumeStudySourceId =
          selectSentenceStudyResumeSourceId(withActivity);
        const hasSentenceStudyUnits = hasSentenceStudyCapableUnits(units);
        const studiedCount = units.filter(
          (unit) =>
            unit.status === "in_progress" || unit.status === "completed",
        ).length;

        setEpubDetails((prev) => ({
          ...prev,
          [bookId]: {
            loading: false,
            resumeSourceId,
            resumeStudySourceId,
            hasSentenceStudyUnits,
            chapterCount: units.length,
            studiedCount,
          },
        }));
      } catch {
        setEpubDetails((prev) => ({
          ...prev,
          [bookId]: {
            loading: false,
            resumeSourceId: null,
            resumeStudySourceId: null,
            hasSentenceStudyUnits: false,
            chapterCount: 0,
            studiedCount: 0,
          },
        }));
      } finally {
        epubDetailRequestsRef.current.delete(bookId);
      }
    },
    [epubDetails],
  );

  const downloads = sourcesQuery.data?.downloads ?? [];
  const continueRecords = continueQuery.data ?? [];
  const podcastFeeds = sourcesQuery.data?.podcastFeeds ?? [];
  const comicCatalogItems = sourcesQuery.data?.comicCatalogItems ?? [];
  const pdfCatalogItems = sourcesQuery.data?.pdfCatalogItems ?? [];
  const epubCoverByItemId = sourcesQuery.data?.epubCoverByItemId ?? {};
  const epubCatalogMetaByItemId =
    sourcesQuery.data?.epubCatalogMetaByItemId ?? {};
  const collectionDetailSummary = sourcesQuery.data?.sourceSummary ?? null;
  const sourceSummary = sourceSummaryQuery.data ?? null;
  const hasFullSourceData = Boolean(sourcesQuery.data);

  const collectionSources = useMemo<Record<CollectionId, SourceCard[]>>(() => {
    const detailedSources = buildCollectionSources({
      assetUrlResolver: resolveAssetUrl,
      comicCatalogItems,
      downloads,
      epubCatalogMetaByItemId,
      epubCoverByItemId,
      epubDetails,
      pdfCatalogItems,
      podcastFeeds,
    });

    if (!activeCollectionQueryId || !collectionDetailSummary) {
      return detailedSources;
    }

    const summarySources = buildSourceSummaryPreviewSources({
      assetUrlResolver: resolveAssetUrl,
      summary: collectionDetailSummary,
    });

    return {
      ...detailedSources,
      [activeCollectionQueryId]: summarySources[activeCollectionQueryId],
    };
  }, [
    activeCollectionQueryId,
    comicCatalogItems,
    collectionDetailSummary,
    downloads,
    epubCatalogMetaByItemId,
    epubCoverByItemId,
    epubDetails,
    pdfCatalogItems,
    podcastFeeds,
  ]);

  const sourceSummaryPreviewSources = useMemo<
    Record<CollectionId, SourceCard[]>
  >(
    () =>
      buildSourceSummaryPreviewSources({
        assetUrlResolver: resolveAssetUrl,
        summary: sourceSummary,
      }),
    [sourceSummary],
  );

  const collectionCounts = useMemo<Record<CollectionId, number>>(() => {
    return buildMobileCollectionCounts(sourceSummary);
  }, [sourceSummary]);

  const collections = useMemo(
    () =>
      (Object.keys(COLLECTION_META) as CollectionId[]).map((id) => ({
        id,
        ...COLLECTION_META[id],
        count: collectionCounts[id] || 0,
      })),
    [collectionCounts],
  );

  const homePreviewSources = useMemo<Record<CollectionId, SourceCard[]>>(() => {
    void sourcePreviewRefreshKey;
    const previewSources = sourceSummaryPreviewSources;
    return {
      reading: pickRandomPreviewSources(previewSources.reading, 12),
      podcast: pickRandomPreviewSources(previewSources.podcast, 12),
      audiobook: pickRandomPreviewSources(previewSources.audiobook, 12),
      "visual-reading": pickRandomPreviewSources(
        previewSources["visual-reading"],
        12,
      ),
    };
  }, [sourcePreviewRefreshKey, sourceSummaryPreviewSources]);

  const activeCollection =
    activeCollectionId === null
      ? null
      : collections.find((item) => item.id === activeCollectionId) || null;

  const activeSource =
    activeCollectionId && activeSourceId
      ? findSourceCardById(
          collectionSources[activeCollectionId],
          activeSourceId,
        ) ||
        findSourceCardById(
          sourceSummaryPreviewSources[activeCollectionId],
          activeSourceId,
        )
      : null;
  const activeCollectionRenderer = activeCollectionId
    ? mobileCollectionRenderers[activeCollectionId]
    : null;

  const visualReadingOcrSourceIdKey = useMemo(
    () =>
      activeCollectionId === "visual-reading"
        ? (collectionSources["visual-reading"] || [])
            .filter(
              (source) => source.sourceType === "comic" && !source.isProblem,
            )
            .map(getComicOcrSourceId)
            .join("\n")
        : "",
    [activeCollectionId, collectionSources],
  );

  const refreshOcrJob = useCallback(
    async (sourceId: string, options?: RequestInit) => {
      if (ocrJobRequestsInFlightRef.current.has(sourceId)) return null;
      ocrJobRequestsInFlightRef.current.add(sourceId);
      try {
        const response = await getComicOcrItemJob(sourceId, options);
        setOcrJobsBySourceId((current) => ({
          ...current,
          [sourceId]: response.job ?? null,
        }));
        return response.job ?? null;
      } finally {
        ocrJobRequestsInFlightRef.current.delete(sourceId);
      }
    },
    [],
  );

  useEffect(() => {
    if (!visualReadingOcrSourceIdKey) return;

    const controller = new AbortController();
    for (const sourceId of visualReadingOcrSourceIdKey.split("\n")) {
      void refreshOcrJob(sourceId, { signal: controller.signal }).catch(
        (error) => {
          if (error instanceof Error && error.name === "AbortError") return;
        },
      );
    }
    return () => controller.abort();
  }, [refreshOcrJob, visualReadingOcrSourceIdKey]);

  const hasActiveOcrJob = useMemo(
    () => Object.values(ocrJobsBySourceId).some(isActiveOcrJob),
    [ocrJobsBySourceId],
  );

  useEffect(() => {
    if (!hasActiveOcrJob) return;

    const timerId = setInterval(() => {
      for (const [sourceId, job] of Object.entries(ocrJobsBySourceId)) {
        if (isActiveOcrJob(job)) {
          void refreshOcrJob(sourceId).catch(() => undefined);
        }
      }
    }, 2_000);
    return () => clearInterval(timerId);
  }, [hasActiveOcrJob, ocrJobsBySourceId, refreshOcrJob]);

  useEffect(() => {
    if (
      view === "source" &&
      activeSource?.sourceType === "epub" &&
      !activeSource.isProblem
    ) {
      void ensureEpubDetail(activeSource.itemId);
    }
  }, [activeSource, ensureEpubDetail, view]);

  const continueItems = useMemo<ContinueItem[]>(() => {
    return buildContinueItems({
      assetUrlResolver: resolveAssetUrl,
      continueRecords,
    });
  }, [continueRecords]);
  const hasSourceData = Boolean(sourceSummary);
  const isNoHistoryAndAllSourcesEmpty =
    hasSourceData &&
    isNavFullyEmpty({
      continueItemsCount: continueItems.length,
      collectionCounts,
    });

  const protectedCoverUrls = useMemo(() => {
    const urls = new Set<string>();

    for (const item of continueItems) {
      if (item.coverImage && isProtectedAssetUrl(item.coverImage)) {
        urls.add(withAuthNonce(item.coverImage));
      }
    }

    const protectedSourceGroups = hasFullSourceData
      ? collectionSources
      : sourceSummaryPreviewSources;
    for (const group of Object.values(protectedSourceGroups)) {
      for (const source of group) {
        if (source.coverImage && isProtectedAssetUrl(source.coverImage)) {
          urls.add(withAuthNonce(source.coverImage));
        }
      }
    }

    return Array.from(urls);
  }, [
    collectionSources,
    continueItems,
    hasFullSourceData,
    sourceSummaryPreviewSources,
  ]);

  useEffect(() => {
    if (!accountCacheScopeKey || protectedCoverUrls.length === 0) {
      return;
    }

    const pending = protectedCoverUrls.filter(
      (url) =>
        !protectedCoverQueuedRef.current.has(url) &&
        !failedProtectedCoverUrlsRef.current.has(url),
    );
    if (pending.length === 0) return;

    // Mark as queued immediately so subsequent renders don't re-trigger
    for (const url of pending) {
      protectedCoverQueuedRef.current.add(url);
    }

    let cancelled = false;
    const completed = new Set<string>();

    // Defer downloads until after any ongoing navigation/animation finishes
    const interactionHandle = InteractionManager.runAfterInteractions(() => {
      void (async () => {
        const { localUris } = await cacheProtectedCovers({
          urls: pending,
          cacheScopeKey: accountCacheScopeKey,
          isCancelled: () => cancelled,
          onCompleted: (url) => {
            completed.add(url);
          },
          onFailed: (url) => {
            failedProtectedCoverUrlsRef.current.add(url);
          },
        });
        if (cancelled || Object.keys(localUris).length === 0) return;
        // Single batched state update instead of N individual updates
        setProtectedCoverUriMap((prev) => {
          const next = { ...prev, ...localUris };
          // Skip update if nothing actually changed
          if (Object.keys(next).length === Object.keys(prev).length) {
            const allSame = Object.entries(localUris).every(
              ([k, v]) => prev[k] === v,
            );
            if (allSame) return prev;
          }
          return next;
        });
      })();
    });

    return () => {
      cancelled = true;
      interactionHandle.cancel();
      releaseQueuedProtectedCovers(
        protectedCoverQueuedRef.current,
        pending,
        completed,
      );
    };
  }, [accountCacheScopeKey, imageAuthToken, protectedCoverUrls]);

  const resolveRenderCoverUri = useCallback(
    (uri?: string) => {
      if (!uri) return undefined;
      if (!isProtectedAssetUrl(uri)) return uri;
      return protectedCoverUriMap[withAuthNonce(uri)] || uri;
    },
    [protectedCoverUriMap],
  );

  const openPath = useCallback(
    (path: string, origin?: string) => {
      let mobilePath = mapBackendRouteToMobile(path);
      if (origin === "continue_card" && mobilePath.startsWith("/reading/")) {
        const separator = mobilePath.includes("?") ? "&" : "?";
        mobilePath = `${mobilePath}${separator}resume=1&resume_nonce=${Date.now()}`;
      }
      router.push(mobilePath as never);
      deferNavSideEffect(() => {
        trackEvent({
          event_name: "nav_open_route",
          module: "nav",
          action: "open_route",
          source_type: "mobile_nav",
          content_id: mobilePath,
          attributes: {
            path: mobilePath,
            origin: origin || "nav",
            original_path: path,
          },
        });
      });
    },
    [router],
  );

  const openSetupDestination = useCallback(
    (collectionId: CollectionId) => {
      openPath(
        COLLECTION_EMPTY_META[collectionId].setupPath,
        "collection_setup",
      );
    },
    [openPath],
  );

  const goHome = useCallback(() => {
    refreshSourcePreviews();
    setView("home");
    setActiveCollectionId(null);
    setActiveSourceId(null);
  }, [refreshSourcePreviews]);

  const openCollection = useCallback(
    (collectionId: CollectionId) => {
      if (collectionId === "podcast") {
        openPath(PODCAST_SOURCE_ENTRY_PATH, "collection_card");
        return;
      }

      setActiveCollectionId(collectionId);
      setActiveSourceId(null);
      setView("collection");
      trackEvent({
        event_name: "nav_open_collection",
        module: "nav",
        action: "open_collection",
        source_type: "mobile_nav",
        content_id: collectionId,
      });
    },
    [openPath],
  );

  const openSource = useCallback(
    (source: SourceCard) => {
      if (source.sourceType === "podcast") {
        openPath(PODCAST_SOURCE_ENTRY_PATH, "source_card");
        return;
      }

      setActiveCollectionId(source.collectionId);
      setActiveSourceId(source.id);
      setView("source");

      if (source.sourceType === "epub" && !source.isProblem) {
        void ensureEpubDetail(source.itemId);
      }

      trackEvent({
        event_name: "nav_open_source",
        module: "nav",
        action: "open_source",
        source_type: source.sourceType,
        content_id: source.itemId,
        attributes: { source_card_id: source.id },
      });
    },
    [ensureEpubDetail, openPath],
  );

  const startVisualReadingOcrJob = useCallback(
    async (source: SourceCard) => {
      const sourceId = getComicOcrSourceId(source);
      if (
        startingOcrSourceIds[sourceId] ||
        isActiveOcrJob(ocrJobsBySourceId[sourceId])
      ) {
        return;
      }

      setStartingOcrSourceIds((current) => ({ ...current, [sourceId]: true }));
      try {
        const job = await startComicOcrItemJob(sourceId);
        setOcrJobsBySourceId((current) => ({ ...current, [sourceId]: job }));
        trackEvent({
          event_name: "nav_visual_reading_start_comic_ocr_job",
          module: "nav",
          action: "start_comic_ocr_job",
          source_type: "comic",
          content_id: source.itemId,
          attributes: { status: job.status, total_targets: job.total_targets },
        });
      } finally {
        setStartingOcrSourceIds((current) => ({
          ...current,
          [sourceId]: false,
        }));
      }
    },
    [ocrJobsBySourceId, startingOcrSourceIds],
  );

  const renderVisualReadingCoverActions = useCallback(
    (source: SourceCard) => {
      if (
        source.collectionId !== "visual-reading" ||
        source.sourceType !== "comic" ||
        source.isProblem
      ) {
        return null;
      }

      const sourceId = getComicOcrSourceId(source);
      const job = ocrJobsBySourceId[sourceId];
      const isBusy =
        Boolean(startingOcrSourceIds[sourceId]) || isActiveOcrJob(job);

      return (
        <TouchableOpacity
          accessibilityLabel={`Start OCR for ${source.title}`}
          accessibilityRole="button"
          activeOpacity={0.85}
          disabled={isBusy}
          onPress={(event) => {
            event?.stopPropagation?.();
            void startVisualReadingOcrJob(source);
          }}
          style={navScreenStyles.sourceCoverActionButton}
        >
          {isBusy ? (
            <ActivityIndicator size="small" color={COLOR_ICON_PRIMARY} />
          ) : (
            <ScanText
              size={coverOverlayActionIconSize}
              color={coverOverlayActionIconColor}
            />
          )}
        </TouchableOpacity>
      );
    },
    [ocrJobsBySourceId, startVisualReadingOcrJob, startingOcrSourceIds],
  );

  const renderVisualReadingCoverStatus = useCallback(
    (source: SourceCard) => {
      if (
        source.collectionId !== "visual-reading" ||
        source.sourceType !== "comic" ||
        source.isProblem
      ) {
        return null;
      }

      const sourceId = getComicOcrSourceId(source);
      const label = startingOcrSourceIds[sourceId]
        ? "OCR..."
        : getOcrJobLabel(ocrJobsBySourceId[sourceId], null);
      if (!label) return null;

      return (
        <View style={navScreenStyles.sourceCoverStatusBadge}>
          <Text style={navScreenStyles.sourceCoverStatusText}>{label}</Text>
        </View>
      );
    },
    [ocrJobsBySourceId, startingOcrSourceIds],
  );

  const goBack = useCallback(() => {
    if (view === "source") {
      if (activeCollectionId) {
        setView("collection");
        setActiveSourceId(null);
      } else {
        goHome();
      }
      return;
    }
    goHome();
  }, [activeCollectionId, goHome, view]);

  useNavBackHandler({
    enabled: view !== "home",
    onBack: goBack,
  });

  const handleNoHistoryPrimaryStart = (sourceType: CollectionId) => {
    openPath(getNoHistoryPrimaryPath(sourceType), "no_history_primary");
  };

  const noHistoryHeroProps: {
    title?: string;
    description?: string;
    actions: NoHistoryTaskHeroAction[];
  } = (() => {
    if (isNoHistoryAndAllSourcesEmpty) {
      return {
        title: "Add a source to start learning",
        description:
          "Choose a reading source, podcast, audiobook, PDF, or comic. Your sessions will appear here after you start.",
        actions: [
          {
            id: "podcast-search",
            label: "Find Podcasts",
            onPress: () => openSetupDestination("podcast"),
            variant: "primary",
          },
          {
            id: "sources",
            label: "Open Sources",
            onPress: () => openSetupDestination("reading"),
          },
          {
            id: "visual-reading",
            label: "Open Visual Reading",
            onPress: () => openSetupDestination("visual-reading"),
          },
        ],
      };
    }

    if (hasSourceData) {
      const actions: NoHistoryTaskHeroAction[] = [];
      for (const collectionId of Object.keys(
        COLLECTION_META,
      ) as CollectionId[]) {
        if ((collectionCounts[collectionId] || 0) <= 0) continue;
        actions.push({
          id: collectionId,
          label: COLLECTION_EMPTY_META[collectionId].heroLabel,
          onPress: () => openCollection(collectionId),
          variant: actions.length === 0 ? "primary" : "secondary",
        });
        if (actions.length >= 3) break;
      }

      return {
        title: "Start your first 5-minute session",
        description:
          "Choose a source and LumoraLingo will remember your progress here.",
        actions:
          actions.length > 0
            ? actions
            : [
                {
                  id: "podcast-search",
                  label: "Find Podcasts",
                  onPress: () => openSetupDestination("podcast"),
                  variant: "primary",
                },
              ],
      };
    }

    return {
      actions: [
        {
          id: "reading",
          label: "Start Reading",
          onPress: () => handleNoHistoryPrimaryStart("reading"),
          variant: "primary",
        },
        {
          id: "podcast",
          label: "Start Podcast",
          onPress: () => handleNoHistoryPrimaryStart("podcast"),
        },
        {
          id: "audiobook",
          label: "Start Audiobook",
          onPress: () => handleNoHistoryPrimaryStart("audiobook"),
        },
      ],
    };
  })();

  const sourceModes = useMemo<LearningMode[]>(() => {
    return buildSourceModes({ activeSource, epubDetails });
  }, [activeSource, epubDetails]);

  const loading =
    !accountCacheScopeKey || (continueQuery.isLoading && !continueQuery.data);
  const error = !continueQuery.data ? continueQuery.error : null;
  const homeSourcesLoading =
    Boolean(accountCacheScopeKey) &&
    sourceSummaryQuery.isLoading &&
    !sourceSummary;
  const homeSourcesError = !sourceSummary ? sourceSummaryQuery.error : null;
  const collectionSourcesLoading =
    Boolean(accountCacheScopeKey) &&
    sourcesQuery.isLoading &&
    !sourcesQuery.data;
  const collectionSourcesError = !sourcesQuery.data ? sourcesQuery.error : null;
  const sourceViewLoading = shouldShowSourceLoadingState({
    activeSource,
    hasFullSourceData,
    hasSourceDataError: Boolean(collectionSourcesError),
    isSourceDataLoading: collectionSourcesLoading,
    view,
  });
  const animateHomeEntrance = shouldAnimateHomeEntranceRef.current;

  useEffect(() => {
    if (view === "home" && !loading && !error) {
      shouldAnimateHomeEntranceRef.current = false;
    }
  }, [error, loading, view]);

  const activeCollectionSources = activeCollectionId
    ? collectionSources[activeCollectionId]
    : [];
  const shouldRenderVirtualizedCollection = Boolean(
    !loading &&
    !error &&
    view === "collection" &&
    activeCollectionId &&
    activeCollection &&
    !collectionSourcesLoading &&
    !collectionSourcesError &&
    activeCollectionSources.length > 0,
  );
  const collectionHeader = activeCollection ? (
    <>
      <TouchableOpacity
        className="mt-3 mb-5 self-start px-3 py-2 rounded-full border border-border-default bg-surface-card flex-row items-center"
        style={nativeWindFallbacks.borderDefault}
        onPress={goBack}
      >
        <ArrowLeft size={14} color={COLOR_ICON_MUTED} />
        <Text className="text-text-secondary text-xs font-bold uppercase ml-1.5">
          Back to Collections
        </Text>
      </TouchableOpacity>

      <View className="mb-3">
        <Text className="text-text-primary text-[32px] font-bold tracking-tight">
          {activeCollection.title}
        </Text>
        <Text className="text-text-secondary text-xs mt-1">
          {activeCollection.subtitle}
        </Text>
        <Text className="text-text-muted text-xs mt-2 leading-5">
          {activeCollection.description}
        </Text>
      </View>
    </>
  ) : null;

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaceStyles.page}
    >
      <MobileNavBackdrop />

      {shouldRenderVirtualizedCollection ? (
        <NavSourceGrid
          imageAuthToken={imageAuthToken}
          sources={activeCollectionSources}
          sourceCardWidth={sourceCardWidth}
          resolveRenderCoverUri={resolveRenderCoverUri}
          onOpenSource={openSource}
          renderSourceCard={activeCollectionRenderer?.renderSourceCard}
          renderCoverActions={renderVisualReadingCoverActions}
          renderCoverStatus={renderVisualReadingCoverStatus}
          ListHeaderComponent={collectionHeader}
          contentContainerStyle={navScreenStyles.collectionListContent}
          style={surfaceStyles.pageBackground}
        />
      ) : (
        <ScrollView
          className="relative flex-1 px-5 pt-7"
          style={surfaceStyles.pageBackground}
          showsVerticalScrollIndicator={false}
          contentContainerStyle={navScreenStyles.scrollContent}
        >
          {loading ? (
            <NavHomeLoadingSkeleton contentWidth={contentWidth} />
          ) : error ? (
            <View
              className="bg-surface-card border border-border-default rounded-2xl p-4 mt-2"
              style={nativeWindFallbacks.borderDefault}
            >
              <Text className="text-text-primary font-semibold">
                Dashboard unavailable
              </Text>
              <Text className="text-text-muted text-xs mt-1 leading-5">
                {error instanceof Error ? error.message : "Please retry."}
              </Text>
              <TouchableOpacity
                className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-surface-raised"
                style={nativeWindFallbacks.borderDefault}
                onPress={() => {
                  refetchDashboardData();
                }}
              >
                <Text className="text-text-secondary text-[11px] font-bold uppercase">
                  Retry
                </Text>
              </TouchableOpacity>
            </View>
          ) : null}

          {!loading && !error && view === "home" ? (
            <>
              <NavHomeEntrance animate={animateHomeEntrance} index={0}>
                <View className="mb-5 mt-3">
                  <Text className="text-text-primary text-2xl font-bold tracking-tight">
                    Pick up where you left off.
                  </Text>
                </View>

                {continueItems.length === 0 ? (
                  <NoHistoryTaskHero
                    title={noHistoryHeroProps.title}
                    description={noHistoryHeroProps.description}
                    actions={noHistoryHeroProps.actions}
                  />
                ) : (
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    contentContainerStyle={{ paddingRight: 8 }}
                  >
                    {continueItems.map((item, index) => {
                      const path = mapBackendRouteToMobile(item.path);
                      return (
                        <View
                          key={item.id}
                          className="mr-3"
                          style={{ width: continueCardWidth }}
                        >
                          <TouchableOpacity
                            activeOpacity={0.72}
                            onPress={() => {
                              openPath(item.path, "continue_card");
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
                            <CoverCard
                              title={item.title}
                              subtitle={item.subtitle}
                              coverGlyph={item.coverGlyph}
                              coverImage={resolveRenderCoverUri(
                                item.coverImage,
                              )}
                              imageAuthToken={imageAuthToken}
                              toneIndex={index + 1}
                              typeLabel={item.type}
                              modeBadge={item.modeBadge}
                              chapterBadge={item.chapterBadge}
                              progress={item.progress}
                              recyclingKey={item.id}
                            />
                            <View className="mt-2 min-h-[40px]">
                              <Text
                                className="text-text-primary text-xs font-bold"
                                numberOfLines={1}
                              >
                                {item.title}
                              </Text>
                              <Text
                                className="text-text-muted text-[11px]"
                                numberOfLines={1}
                              >
                                {item.subtitle}
                              </Text>
                            </View>
                          </TouchableOpacity>
                        </View>
                      );
                    })}
                  </ScrollView>
                )}
              </NavHomeEntrance>

              <NavHomeEntrance animate={animateHomeEntrance} index={1}>
                {homeSourcesLoading ? (
                  <NavHomeCollectionLoadingSkeleton />
                ) : homeSourcesError ? (
                  <View
                    className="bg-surface-card border border-border-default rounded-2xl p-4"
                    style={nativeWindFallbacks.borderDefault}
                  >
                    <Text className="text-text-primary font-semibold">
                      Sources unavailable
                    </Text>
                    <Text className="text-text-muted text-xs mt-1 leading-5">
                      {homeSourcesError instanceof Error
                        ? homeSourcesError.message
                        : "Please retry."}
                    </Text>
                    <TouchableOpacity
                      className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-surface-raised"
                      style={nativeWindFallbacks.borderDefault}
                      onPress={() => {
                        void sourceSummaryQuery.refetch();
                      }}
                    >
                      <Text className="text-text-secondary text-[11px] font-bold uppercase">
                        Retry Sources
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View className="mt-8">
                    {collections.map((collection) => {
                      const sourceList = homePreviewSources[collection.id];
                      const emptyMeta = COLLECTION_EMPTY_META[collection.id];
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
                                <Text
                                  className="text-text-muted text-xs leading-5"
                                  numberOfLines={2}
                                >
                                  {collection.description}
                                </Text>
                              </View>
                              <View className="mt-0.5 flex-row items-center gap-2">
                                {collection.id === "podcast" ? (
                                  <PodcastHubHints testID="mobile-home-collection-hub-hints-podcast" />
                                ) : null}
                                <View
                                  className="flex-row items-center rounded-full border border-border-default bg-surface-raised px-2.5 py-1"
                                  style={nativeWindFallbacks.borderDefault}
                                >
                                  <Text className="text-text-muted text-[10px] font-bold uppercase mr-1">
                                    {collection.count} sources
                                  </Text>
                                  <ArrowRight
                                    size={12}
                                    color={COLOR_ICON_SUBTLE}
                                  />
                                </View>
                              </View>
                            </View>
                          </TouchableOpacity>

                          {sourceList.length > 0 ? (
                            <HomeCollectionRail
                              collectionId={collection.id}
                              imageAuthToken={imageAuthToken}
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
                                {hasAvailableSources ? "Browse" : "Start setup"}
                              </Text>
                            </TouchableOpacity>
                          )}
                        </View>
                      );
                    })}
                  </View>
                )}
              </NavHomeEntrance>
            </>
          ) : null}

          {!loading &&
          !error &&
          view === "collection" &&
          activeCollectionId &&
          activeCollection ? (
            <>
              {collectionHeader}

              {collectionSourcesLoading ? (
                activeCollectionRenderer ? (
                  <activeCollectionRenderer.LoadingSkeleton />
                ) : null
              ) : collectionSourcesError ? (
                <View
                  className="bg-surface-card border border-border-default rounded-2xl p-4 mt-4"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-text-primary font-semibold">
                    Sources unavailable
                  </Text>
                  <Text className="text-text-muted text-xs mt-1 leading-5">
                    {collectionSourcesError instanceof Error
                      ? collectionSourcesError.message
                      : "Please retry."}
                  </Text>
                  <TouchableOpacity
                    className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-surface-raised"
                    style={nativeWindFallbacks.borderDefault}
                    onPress={() => {
                      void sourcesQuery.refetch();
                    }}
                  >
                    <Text className="text-text-secondary text-[11px] font-bold uppercase">
                      Retry Sources
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : collectionSources[activeCollectionId].length === 0 ? (
                <View
                  className="bg-surface-card border border-border-default rounded-2xl p-4 mt-4"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-text-primary font-semibold">
                    {activeCollectionId === "visual-reading"
                      ? "No PDFs or comics yet"
                      : "No sources yet"}
                  </Text>
                  <Text className="text-text-muted text-xs mt-1 leading-5">
                    {activeCollectionId === "visual-reading"
                      ? "PDFs, ZIP/CBZ comics, and image-page EPUBs from your local libraries will appear here."
                      : "Open Sources to subscribe or download this collection."}
                  </Text>
                  <TouchableOpacity
                    className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-surface-raised"
                    style={nativeWindFallbacks.borderDefault}
                    onPress={() =>
                      openPath(
                        activeCollectionId === "visual-reading"
                          ? "/comic"
                          : "/sources?tab=library",
                        "collection_empty",
                      )
                    }
                  >
                    <Text className="text-text-secondary text-[11px] font-bold uppercase">
                      {activeCollectionId === "visual-reading"
                        ? "Open Visual Reading"
                        : "Open Sources"}
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View className="mt-4 flex-row flex-wrap justify-between">
                  {collectionSources[activeCollectionId].map((source) => (
                    <View
                      key={source.id}
                      className="mb-2"
                      style={{ width: sourceCardWidth }}
                    >
                      {activeCollectionRenderer?.renderSourceCard ? (
                        activeCollectionRenderer.renderSourceCard({
                          source,
                          sourceCardWidth,
                          resolveRenderCoverUri,
                          onOpenSource: openSource,
                        })
                      ) : (
                        <TouchableOpacity onPress={() => openSource(source)}>
                          <CoverCard
                            title={source.title}
                            subtitle={source.subtitle}
                            coverGlyph={source.coverGlyph}
                            coverImage={resolveRenderCoverUri(
                              source.coverImage,
                            )}
                            imageAuthToken={imageAuthToken}
                            toneIndex={source.toneIndex}
                            typeLabel={
                              source.sourceType === "epub"
                                ? "EPUB"
                                : source.sourceType.toUpperCase()
                            }
                            problemLabel={
                              source.isProblem ? "FAILED" : undefined
                            }
                            recyclingKey={source.id}
                            showBorder={false}
                          />
                          <View className="mt-2 min-h-[48px]">
                            <Text
                              className="text-text-primary text-xs font-bold"
                              numberOfLines={2}
                            >
                              {source.title}
                            </Text>
                            <Text
                              className="text-text-muted text-[11px] mt-0.5"
                              numberOfLines={1}
                            >
                              {source.subtitle}
                            </Text>
                          </View>
                        </TouchableOpacity>
                      )}
                    </View>
                  ))}
                </View>
              )}
            </>
          ) : null}

          {!loading &&
          !error &&
          view === "source" &&
          !activeSource &&
          activeCollectionId ? (
            <>
              <TouchableOpacity
                className="mt-3 mb-5 self-start px-3 py-2 rounded-full border border-border-default bg-surface-card flex-row items-center"
                style={nativeWindFallbacks.borderDefault}
                onPress={goBack}
              >
                <ArrowLeft size={14} color={COLOR_ICON_MUTED} />
                <Text className="text-text-secondary text-xs font-bold uppercase ml-1.5">
                  Back to Sources
                </Text>
              </TouchableOpacity>

              {sourceViewLoading ? (
                activeCollectionRenderer ? (
                  <activeCollectionRenderer.LoadingSkeleton />
                ) : null
              ) : collectionSourcesError ? (
                <View
                  className="bg-surface-card border border-border-default rounded-2xl p-4 mt-4"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-text-primary font-semibold">
                    Sources unavailable
                  </Text>
                  <Text className="text-text-muted text-xs mt-1 leading-5">
                    {collectionSourcesError instanceof Error
                      ? collectionSourcesError.message
                      : "Please retry."}
                  </Text>
                  <TouchableOpacity
                    className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-surface-raised"
                    style={nativeWindFallbacks.borderDefault}
                    onPress={() => {
                      void sourcesQuery.refetch();
                    }}
                  >
                    <Text className="text-text-secondary text-[11px] font-bold uppercase">
                      Retry Sources
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : (
                <View
                  className="bg-surface-card border border-border-default rounded-2xl p-4 mt-4"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-text-primary font-semibold">
                    Source not found
                  </Text>
                  <Text className="text-text-muted text-xs mt-1 leading-5">
                    This source may have been removed or is not available in the
                    current collection.
                  </Text>
                </View>
              )}
            </>
          ) : null}

          {!loading &&
          !error &&
          view === "source" &&
          activeSource &&
          activeCollectionId ? (
            <>
              <TouchableOpacity
                className="mt-3 mb-5 self-start px-3 py-2 rounded-full border border-border-default bg-surface-card flex-row items-center"
                style={nativeWindFallbacks.borderDefault}
                onPress={goBack}
              >
                <ArrowLeft size={14} color={COLOR_ICON_MUTED} />
                <Text className="text-text-secondary text-xs font-bold uppercase ml-1.5">
                  Back to Sources
                </Text>
              </TouchableOpacity>

              <View
                className="bg-surface-card border border-border-default rounded-2xl p-4 mb-6"
                style={nativeWindFallbacks.borderDefault}
              >
                <View className="w-[108px] self-center">
                  <CoverCard
                    title={activeSource.title}
                    subtitle={activeSource.subtitle}
                    coverGlyph={activeSource.coverGlyph}
                    coverImage={resolveRenderCoverUri(activeSource.coverImage)}
                    imageAuthToken={imageAuthToken}
                    toneIndex={activeSource.toneIndex}
                    typeLabel={
                      activeSource.sourceType === "epub"
                        ? "EPUB"
                        : activeSource.sourceType.toUpperCase()
                    }
                    problemLabel={activeSource.isProblem ? "FAILED" : undefined}
                    recyclingKey={activeSource.id}
                    showBorder={false}
                  />
                </View>

                <View className="mt-4">
                  <View
                    className="self-start rounded-full border border-border-default bg-surface-raised px-2.5 py-1"
                    style={nativeWindFallbacks.borderDefault}
                  >
                    <Text className="text-text-muted text-[10px] uppercase font-bold">
                      {COLLECTION_META[activeCollectionId].title}
                    </Text>
                  </View>
                  <Text
                    className="text-text-primary text-[30px] font-bold mt-3 tracking-tight"
                    numberOfLines={2}
                  >
                    {activeSource.title}
                  </Text>
                  <Text
                    className="text-text-secondary text-sm mt-1"
                    numberOfLines={1}
                  >
                    {activeSource.subtitle}
                  </Text>
                  <Text className="text-text-muted text-sm mt-3 leading-6">
                    {activeSource.summary}
                  </Text>
                </View>
              </View>

              <SectionHeader
                title="Study Modes"
                subtitle="Select to start"
                rightLabel={`${sourceModes.length} modes`}
              />

              {activeSource.isProblem ? (
                <View
                  className="mb-4 rounded-2xl border border-border-default bg-surface-card p-4"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-text-primary text-sm font-bold">
                    {activeSource.problemTitle ||
                      (activeSource.sourceType === "comic"
                        ? "Unreadable archive"
                        : "Source unavailable")}
                  </Text>
                  <Text className="text-text-muted mt-1 text-xs leading-5">
                    {activeSource.problemText ||
                      (activeSource.sourceType === "comic"
                        ? "LumoraLingo found this comic, but it does not contain readable image pages."
                        : "This source cannot be opened right now.")}
                  </Text>
                </View>
              ) : null}

              <View className="flex-row flex-wrap -mx-1">
                {sourceModes.map((mode) => {
                  const Icon = mode.icon;
                  return (
                    <View
                      key={mode.id}
                      className="px-1 mb-2.5"
                      style={{ width: modeCardWidth + 8 }}
                    >
                      <TouchableOpacity
                        className="bg-surface-card border border-border-default rounded-2xl px-4 py-4"
                        style={nativeWindFallbacks.borderDefault}
                        onPress={() => {
                          trackEvent({
                            event_name: "nav_open_source_mode",
                            module: "nav",
                            action: "open_source_mode",
                            source_type: activeSource.sourceType,
                            content_id: activeSource.itemId,
                            attributes: { mode_id: mode.id, path: mode.path },
                          });
                          openPath(mode.path, "source_mode");
                        }}
                      >
                        <View className="w-9 h-9 rounded-full bg-surface-raised items-center justify-center mb-3">
                          <Icon size={16} color={COLOR_ICON_MUTED} />
                        </View>
                        <Text
                          className="text-text-primary text-sm font-bold"
                          numberOfLines={1}
                        >
                          {mode.title}
                        </Text>
                        <Text
                          className="text-text-muted text-xs mt-1 leading-5"
                          numberOfLines={2}
                        >
                          {mode.description}
                        </Text>
                      </TouchableOpacity>
                    </View>
                  );
                })}

                {activeSource.sourceType === "epub" &&
                epubDetails[activeSource.itemId]?.loading ? (
                  <View className="self-start mt-1 flex-row items-center">
                    <ActivityIndicator
                      size="small"
                      color={COLOR_ICON_PRIMARY}
                    />
                    <Text className="text-text-muted text-xs ml-2">
                      Loading chapter status...
                    </Text>
                  </View>
                ) : null}
              </View>
            </>
          ) : null}
        </ScrollView>
      )}
    </SafeAreaView>
  );
}
