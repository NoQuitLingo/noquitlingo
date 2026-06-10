import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  ActivityIndicator,
  InteractionManager,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { useFocusEffect, useRouter, useSegments } from "expo-router";
import {
  authService,
  podcastApi,
  readingApi,
  sourcesApi,
  type ItunesSearchResult,
  type SourceDiscoverItem,
} from "@lumoralingo/api";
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
  useMobileNavContinueQuery,
  useMobileNavCollectionSourcesQuery,
  useMobileNavDiscoverRailQuery,
  useMobileNavSourceSummaryQuery,
} from "../queries";
import { useRefreshDashboardOnFocus } from "../useRefreshDashboardOnFocus";
import { useNavBackHandler } from "../useNavBackHandler";
import {
  buildRowItems,
  getNoHistoryPrimaryPath,
  isNavFullyEmpty,
  isProtectedAssetUrl,
  PODCAST_SOURCE_ENTRY_PATH,
  resolveAssetUrl,
  withAuthNonce,
} from "../../../utils/navHelpers";
import {
  CoverCard,
  MiniCoverStack,
  NoHistoryTaskHero,
  SectionHeader,
} from "../../../components/nav/NavCards";
import { MobileNavBackdrop } from "../../../components/nav/MobileNavBackdrop";
import { mobileCollectionRenderers } from "../collectionRenderers";
import { DiscoverRailSection } from "../components/DiscoverRailSection";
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
  type DiscoverMarqueeItem,
  type EpubDetail,
  type EpubUnitsWithStatusResponse,
  type LearningMode,
  type SourceCard,
  type UnitItem,
} from "../navTypes";
import {
  buildCollectionSources,
  buildContinueItems,
  buildDiscoverMarqueeItems,
  buildSourceSummaryPreviewSources,
  buildSourceModes,
  shouldShowSourceLoadingState,
} from "../navDashboardBuilders";
import {
  ArrowLeft,
  ArrowRight,
  ScanText,
} from "lucide-react-native";
import {
  getComicOcrItemJob,
  startComicOcrItemJob,
  type ContentOcrJobResponse,
} from "../../visual-reading/comicApi";

const COLOR_ICON_PRIMARY = colorTokens.text.primary;
const COLOR_ICON_MUTED = colorTokens.text.secondary;
const COLOR_ICON_SUBTLE = colorTokens.text.muted;

const getComicOcrSourceId = (source: SourceCard) =>
  `comic:${source.itemId}:0`;

const isActiveOcrJob = (job?: ContentOcrJobResponse | null) =>
  job?.status === "queued" || job?.status === "processing";

const getOcrJobLabel = (job?: ContentOcrJobResponse | null) => {
  if (!job) return null;
  if (job.status === "queued") return "OCR queued";
  if (job.status === "processing") {
    return `OCR ${Math.round(job.progress_percent || 0)}%`;
  }
  if (job.status === "completed") return "OCR ready";
  if (job.status === "failed") return "OCR failed";
  if (job.status === "cancelled") return "OCR cancelled";
  return null;
};

const navScreenStyles = StyleSheet.create({
  collectionListContent: {
    paddingHorizontal: 20,
    paddingTop: 28,
  },
  scrollContent: {
    paddingBottom: 120,
  },
  sourceCoverActionButton: {
    alignItems: "center",
    borderRadius: 999,
    height: 24,
    justifyContent: "center",
    width: 24,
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
});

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

export default function NavScreen() {
  const router = useRouter();
  const segments = useSegments();
  const currentUser = useCurrentUser();
  const { width: viewportWidth } = useWindowDimensions();
  const segmentKey = segments.join("/");

  const contentWidth = Math.max(280, viewportWidth - 32);
  const continueCardWidth = Math.min(182, Math.max(150, contentWidth * 0.46));
  const sourceCardWidth = Math.max(
    120,
    (contentWidth - NAV_SOURCE_GRID_COLUMN_GAP) / 2,
  );
  const discoverCardWidth = Math.min(198, Math.max(160, contentWidth * 0.54));
  const modeCardWidth =
    viewportWidth >= 420 ? Math.max(120, (contentWidth - 8) / 2) : contentWidth;

  useEffect(() => {
    if (segments[0] === "nav") {
      router.replace(mobileRoutes.tabHome() as never);
    }
  }, [router, segments]);

  const [view, setView] = useState<DashboardView>("home");
  const [activeCollectionId, setActiveCollectionId] =
    useState<CollectionId | null>(null);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);

  const [epubDetails, setEpubDetails] = useState<Record<string, EpubDetail>>(
    {},
  );
  const epubDetailRequestsRef = useRef<Set<string>>(new Set());
  const [showNoHistoryDiscoverRail, setShowNoHistoryDiscoverRail] =
    useState(false);
  const [activeDiscoverCardKey, setActiveDiscoverCardKey] = useState<
    string | null
  >(null);
  const [subscribePending, setSubscribePending] = useState<
    Record<string, boolean>
  >({});
  const [subscribedNow, setSubscribedNow] = useState<Record<string, boolean>>(
    {},
  );
  const [subscribeError, setSubscribeError] = useState<string | null>(null);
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
  }, [currentUser?.id, segmentKey]);

  useEffect(() => {
    setView("home");
    setActiveCollectionId(null);
    setActiveSourceId(null);
    setEpubDetails({});
    setShowNoHistoryDiscoverRail(false);
    setActiveDiscoverCardKey(null);
    setSubscribePending({});
    setSubscribedNow({});
    setSubscribeError(null);
    setProtectedCoverUriMap({});
    failedProtectedCoverUrlsRef.current.clear();
    protectedCoverQueuedRef.current.clear();
  }, [accountCacheScopeKey]);

  const refreshImageAuthToken = useCallback(async (): Promise<string | null> => {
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
  const sourceSummaryQuery = useMobileNavSourceSummaryQuery(accountCacheScopeKey);
  const activeCollectionQueryId =
    view === "collection" || view === "source" ? activeCollectionId : null;
  const sourcesQuery = useMobileNavCollectionSourcesQuery(
    accountCacheScopeKey,
    activeCollectionQueryId,
    Boolean(activeCollectionQueryId),
  );
  const { refetch: refetchContinue } = continueQuery;
  const { refetch: refetchSourceSummary } = sourceSummaryQuery;
  const { refetch: refetchCollectionSources } = sourcesQuery;
  const refetchDashboardData = useCallback(() => {
    void refetchContinue();
    void refetchSourceSummary();
    if (activeCollectionQueryId) {
      void refetchCollectionSources();
    }
  }, [
    activeCollectionQueryId,
    refetchCollectionSources,
    refetchContinue,
    refetchSourceSummary,
  ]);

  useFocusEffect(
    useCallback(() => {
      if (!accountCacheScopeKey) return undefined;

      return subscribeContentProgressChanged((event) => {
        if (
          event.sourceType !== "epub" &&
          event.sourceType !== "podcast" &&
          event.sourceType !== "comic"
        ) {
          return;
        }
        void refetchContinue();
      });
    }, [accountCacheScopeKey, refetchContinue]),
  );

  useRefreshDashboardOnFocus({
    enabled: Boolean(accountCacheScopeKey),
    refetch: refetchDashboardData,
    onFocus: refreshSourcePreviews,
  });

  const ensureEpubDetail = useCallback(async (bookId: string) => {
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
      const resumeStudySourceId = selectSentenceStudyResumeSourceId(withActivity);
      const hasSentenceStudyUnits = hasSentenceStudyCapableUnits(units);
      const studiedCount = units.filter(
        (unit) => unit.status === "in_progress" || unit.status === "completed",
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
  }, [epubDetails]);

  const subscriptions = sourcesQuery.data?.subscriptions ?? [];
  const downloads = sourcesQuery.data?.downloads ?? [];
  const shelfBySubscription = sourcesQuery.data?.shelfBySubscription ?? {};
  const continueRecords = continueQuery.data ?? [];
  const podcastFeeds = sourcesQuery.data?.podcastFeeds ?? [];
  const comicCatalogItems = sourcesQuery.data?.comicCatalogItems ?? [];
  const epubCoverByItemId = sourcesQuery.data?.epubCoverByItemId ?? {};
  const epubCatalogMetaByItemId =
    sourcesQuery.data?.epubCatalogMetaByItemId ?? {};
  const collectionDetailSummary = sourcesQuery.data?.sourceSummary ?? null;
  const sourceSummary = sourceSummaryQuery.data ?? null;
  const hasFullSourceData = Boolean(sourcesQuery.data);
  const hasSourceData = Boolean(sourceSummary) || hasFullSourceData;

  const collectionSources = useMemo<Record<CollectionId, SourceCard[]>>(() => {
    const detailedSources = buildCollectionSources({
      assetUrlResolver: resolveAssetUrl,
      comicCatalogItems,
      downloads,
      epubCatalogMetaByItemId,
      epubCoverByItemId,
      epubDetails,
      podcastFeeds,
      shelfBySubscription,
      subscriptions,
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
    podcastFeeds,
    shelfBySubscription,
    subscriptions,
  ]);

  const sourceSummaryPreviewSources = useMemo<Record<CollectionId, SourceCard[]>>(
    () =>
      buildSourceSummaryPreviewSources({
        assetUrlResolver: resolveAssetUrl,
        summary: sourceSummary,
      }),
    [sourceSummary],
  );

  const collectionCounts = useMemo<Record<CollectionId, number>>(() => {
    const counts = {} as Record<CollectionId, number>;
    for (const id of Object.keys(COLLECTION_META) as CollectionId[]) {
      counts[id] = sourceSummary?.collections?.[id]?.count || 0;
    }
    return counts;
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

  const homePreviewSources = useMemo<Record<CollectionId, SourceCard[]>>(
    () => {
      void sourcePreviewRefreshKey;
      const previewSources = sourceSummaryPreviewSources;
      return {
        reading: pickRandomPreviewSources(previewSources.reading, 3),
        podcast: pickRandomPreviewSources(previewSources.podcast, 3),
        audiobook: pickRandomPreviewSources(previewSources.audiobook, 3),
        "visual-reading": pickRandomPreviewSources(
          previewSources["visual-reading"],
          3,
        ),
      };
    },
    [sourcePreviewRefreshKey, sourceSummaryPreviewSources],
  );

  const activeCollection =
    activeCollectionId === null
      ? null
      : collections.find((item) => item.id === activeCollectionId) || null;

  const activeSource =
    activeCollectionId && activeSourceId
      ? findSourceCardById(collectionSources[activeCollectionId], activeSourceId)
      : null;
  const activeCollectionRenderer = activeCollectionId
    ? mobileCollectionRenderers[activeCollectionId]
    : null;

  const visualReadingOcrSourceIdKey = useMemo(
    () =>
      activeCollectionId === "visual-reading"
        ? (collectionSources["visual-reading"] || [])
            .filter((source) => source.sourceType === "comic" && !source.isProblem)
            .map(getComicOcrSourceId)
            .join("\n")
        : "",
    [activeCollectionId, collectionSources],
  );

  const refreshOcrJob = useCallback(async (sourceId: string, options?: RequestInit) => {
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
  }, []);

  useEffect(() => {
    if (!visualReadingOcrSourceIdKey) return;

    const controller = new AbortController();
    for (const sourceId of visualReadingOcrSourceIdKey.split("\n")) {
      void refreshOcrJob(sourceId, { signal: controller.signal }).catch((error) => {
        if (error instanceof Error && error.name === "AbortError") return;
      });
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

  const isHomeFullyEmpty =
    hasSourceData &&
    isNavFullyEmpty({
      continueItemsCount: continueItems.length,
      collectionCounts,
    });

  const isNoHistoryHomeState =
    hasSourceData && !isHomeFullyEmpty && continueItems.length === 0;
  const isNoHistoryDiscoverRailActive =
    isNoHistoryHomeState && showNoHistoryDiscoverRail;
  const shouldShowDiscoverRail =
    isHomeFullyEmpty || (isNoHistoryHomeState && showNoHistoryDiscoverRail);

  useEffect(() => {
    if (!isNoHistoryHomeState) {
      setShowNoHistoryDiscoverRail(false);
    }
  }, [isNoHistoryHomeState]);

  useEffect(() => {
    if (!shouldShowDiscoverRail) {
      setActiveDiscoverCardKey(null);
    }
  }, [shouldShowDiscoverRail]);

  const discoverQuery = useMobileNavDiscoverRailQuery(
    accountCacheScopeKey,
    hasSourceData &&
      !sourceSummaryQuery.isLoading &&
      !sourceSummaryQuery.error &&
      view === "home" &&
      shouldShowDiscoverRail,
  );

  const discoverRail = discoverQuery.data;

  const subscribedDiscoverSourceIds = useMemo(
    () =>
      new Set(
        subscriptions
          .map((item) => item.source_id)
          .filter(
            (id): id is string =>
              typeof id === "string" && id.trim().length > 0,
          ),
      ),
    [subscriptions],
  );

  const discoverMarqueeItems = useMemo(() => {
    return buildDiscoverMarqueeItems({
      assetUrlResolver: resolveAssetUrl,
      discoverRail,
      subscribedDiscoverSourceIds,
      subscribedNow,
    });
  }, [
    discoverRail,
    subscribedDiscoverSourceIds,
    subscribedNow,
  ]);

  const discoverRows = useMemo(() => {
    if (discoverMarqueeItems.length === 0) return [] as DiscoverMarqueeItem[][];
    return [
      buildRowItems(discoverMarqueeItems, 7, 0),
      buildRowItems(discoverMarqueeItems, 7, 2),
    ];
  }, [discoverMarqueeItems]);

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

    for (const item of discoverMarqueeItems) {
      if (item.coverImage && isProtectedAssetUrl(item.coverImage)) {
        urls.add(withAuthNonce(item.coverImage));
      }
    }

    return Array.from(urls);
  }, [
    collectionSources,
    continueItems,
    discoverMarqueeItems,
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

  const goHome = useCallback(() => {
    refreshSourcePreviews();
    setView("home");
    setActiveCollectionId(null);
    setActiveSourceId(null);
  }, [refreshSourcePreviews]);

  const openCollection = (collectionId: CollectionId) => {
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
  };

  const openSource = useCallback((source: SourceCard) => {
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
  }, [ensureEpubDetail, openPath]);

  const startVisualReadingOcrJob = useCallback(async (source: SourceCard) => {
    const sourceId = getComicOcrSourceId(source);
    if (startingOcrSourceIds[sourceId] || isActiveOcrJob(ocrJobsBySourceId[sourceId])) {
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
      setStartingOcrSourceIds((current) => ({ ...current, [sourceId]: false }));
    }
  }, [ocrJobsBySourceId, startingOcrSourceIds]);

  const renderVisualReadingCoverActions = useCallback(
    (source: SourceCard, close: () => void) => {
      if (
        source.collectionId !== "visual-reading" ||
        source.sourceType !== "comic" ||
        source.isProblem
      ) {
        return null;
      }

      const sourceId = getComicOcrSourceId(source);
      const job = ocrJobsBySourceId[sourceId];
      const isBusy = Boolean(startingOcrSourceIds[sourceId]) || isActiveOcrJob(job);

      return (
        <TouchableOpacity
          accessibilityLabel={`Start OCR for ${source.title}`}
          accessibilityRole="button"
          activeOpacity={0.85}
          disabled={isBusy}
          onPress={(event) => {
            event?.stopPropagation?.();
            close();
            void startVisualReadingOcrJob(source);
          }}
          style={navScreenStyles.sourceCoverActionButton}
        >
          {isBusy ? (
            <ActivityIndicator size="small" color={COLOR_ICON_PRIMARY} />
          ) : (
            <ScanText size={15} color={COLOR_ICON_MUTED} />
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
        : getOcrJobLabel(ocrJobsBySourceId[sourceId]);
      if (!label) return null;

      return (
        <View style={navScreenStyles.sourceCoverStatusBadge}>
          <Text style={navScreenStyles.sourceCoverStatusText}>{label}</Text>
        </View>
      );
    },
    [ocrJobsBySourceId, startingOcrSourceIds],
  );

  const openSourceFromContinue = (item: ContinueItem) => {
    if (!item.sourceCollectionId || !item.sourceId) return;
    if (item.sourceCollectionId === "podcast") {
      openPath(PODCAST_SOURCE_ENTRY_PATH, "continue_source");
      return;
    }

    const sourceList = collectionSources[item.sourceCollectionId];
    const source = findSourceCardById(sourceList, item.sourceId);

    if (source) {
      openSource(source);
      return;
    }

    setActiveCollectionId(item.sourceCollectionId);
    setActiveSourceId(item.sourceId);
    setView("source");
  };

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

  const handleNoHistoryOpenDiscover = () => {
    setShowNoHistoryDiscoverRail(true);
  };

  const handleNoHistoryCloseDiscover = () => {
    setShowNoHistoryDiscoverRail(false);
  };

  const subscribeDiscoverSource = async (item: SourceDiscoverItem) => {
    const key = `discover:${item.source_id}`;
    if (subscribePending[key]) return;

    setSubscribeError(null);
    setSubscribePending((prev) => ({ ...prev, [key]: true }));

    try {
      await sourcesApi.createSubscription(item.source_id);
      setSubscribedNow((prev) => ({ ...prev, [key]: true }));
      await sourceSummaryQuery.refetch();
      if (activeCollectionQueryId) {
        await sourcesQuery.refetch();
      }
      await discoverQuery.refetch();
    } catch (error) {
      setSubscribeError(
        error instanceof Error ? error.message : "Subscribe source failed",
      );
    } finally {
      setSubscribePending((prev) => ({ ...prev, [key]: false }));
    }
  };

  const subscribePodcastSource = async (item: ItunesSearchResult) => {
    const key = `podcast:${item.itunes_id || item.title}`;
    if (subscribePending[key]) return;
    const rss = (item.rss_url || "").trim();
    if (!rss) return;

    setSubscribeError(null);
    setSubscribePending((prev) => ({ ...prev, [key]: true }));

    try {
      await podcastApi.subscribe(rss);
      setSubscribedNow((prev) => ({ ...prev, [key]: true }));
      await sourceSummaryQuery.refetch();
      if (activeCollectionQueryId) {
        await sourcesQuery.refetch();
      }
      await discoverQuery.refetch();
    } catch (error) {
      setSubscribeError(
        error instanceof Error ? error.message : "Follow podcast failed",
      );
    } finally {
      setSubscribePending((prev) => ({ ...prev, [key]: false }));
    }
  };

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
    Boolean(accountCacheScopeKey) && sourcesQuery.isLoading && !sourcesQuery.data;
  const collectionSourcesError = !sourcesQuery.data ? sourcesQuery.error : null;
  const sourceViewLoading = shouldShowSourceLoadingState({
    activeSource,
    hasFullSourceData,
    hasSourceDataError: Boolean(collectionSourcesError),
    isSourceDataLoading: collectionSourcesLoading,
    view,
  });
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
                if (shouldShowDiscoverRail) {
                  void discoverQuery.refetch();
                }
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
            {shouldShowDiscoverRail ? (
              <NavHomeEntrance>
                <DiscoverRailSection
                  isNoHistoryDiscoverRailActive={isNoHistoryDiscoverRailActive}
                  onCloseDiscoverRail={handleNoHistoryCloseDiscover}
                  subscribeError={subscribeError}
                  discoverErrorMessage={discoverRail?.errorMessage}
                  discoverLoading={discoverQuery.isLoading}
                  discoverRows={discoverRows}
                  discoverCardWidth={discoverCardWidth}
                  activeDiscoverCardKey={activeDiscoverCardKey}
                  setActiveDiscoverCardKey={setActiveDiscoverCardKey}
                  resolveRenderCoverUri={resolveRenderCoverUri}
                  subscribePending={subscribePending}
                  subscribeDiscoverSource={subscribeDiscoverSource}
                  subscribePodcastSource={subscribePodcastSource}
                  openPath={openPath}
                />
              </NavHomeEntrance>
            ) : (
              <>
                <NavHomeEntrance index={0}>
                  <View className="mb-5 mt-3">
                    <View
                      className="self-start rounded-full border border-border-default bg-surface-raised px-3 py-1"
                      style={nativeWindFallbacks.borderDefault}
                    >
                      <Text className="text-text-muted text-[10px] uppercase font-bold">
                        Continue Learning
                      </Text>
                    </View>
                    <Text className="text-text-primary text-2xl font-bold tracking-tight mt-3">
                      Pick up where you left off.
                    </Text>
                  </View>

                  {continueItems.length === 0 ? (
                    <NoHistoryTaskHero
                      onStartReading={() =>
                        handleNoHistoryPrimaryStart("reading")
                      }
                      onStartPodcast={() =>
                        handleNoHistoryPrimaryStart("podcast")
                      }
                      onStartAudiobook={() =>
                        handleNoHistoryPrimaryStart("audiobook")
                      }
                      onOpenDiscover={handleNoHistoryOpenDiscover}
                    />
                  ) : (
                    <ScrollView
                      horizontal
                      showsHorizontalScrollIndicator={false}
                      contentContainerStyle={{ paddingRight: 8 }}
                    >
                      {continueItems.map((item, index) => {
                        const Icon = item.icon;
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
                              <View className="mt-1 flex-row items-center">
                                <Icon size={12} color={COLOR_ICON_MUTED} />
                                <Text className="text-text-secondary text-[10px] ml-1">
                                  Continue
                                </Text>
                              </View>
                            </TouchableOpacity>

                            <View className="mt-2 h-7">
                              {item.sourceCollectionId && item.sourceId ? (
                                <TouchableOpacity
                                  className="self-start rounded-full border border-border-default bg-surface-raised px-2.5 py-1 flex-row items-center"
                                  style={nativeWindFallbacks.borderDefault}
                                  onPress={() => openSourceFromContinue(item)}
                                >
                                  <Text className="text-text-secondary text-[10px] font-bold uppercase">
                                    Source
                                  </Text>
                                  <ArrowRight
                                    size={11}
                                    color={COLOR_ICON_SUBTLE}
                                    style={{ marginLeft: 4 }}
                                  />
                                </TouchableOpacity>
                              ) : null}
                            </View>
                          </View>
                        );
                      })}
                    </ScrollView>
                  )}
                </NavHomeEntrance>

                <NavHomeEntrance index={1}>
                  <SectionHeader
                    title="Explore Collections"
                    subtitle="Choose a source domain before selecting one source"
                    rightLabel={`${collections.length} collections`}
                  />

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
                    <View className="gap-2.5">
                      {collections.map((collection) => {
                        const sourceList = homePreviewSources[collection.id];

                        return (
                          <TouchableOpacity
                            key={collection.id}
                            className="rounded-2xl border px-4 py-4"
                            style={surfaceStyles.glassCard}
                            onPress={() => openCollection(collection.id)}
                          >
                            <View className="flex-row items-center justify-between">
                              <View className="flex-1 pr-3">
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
                                <View className="mt-2 flex-row items-center">
                                  <Text className="text-text-muted text-[10px] font-bold uppercase mr-1">
                                    {collection.count} sources
                                  </Text>
                                  <ArrowRight
                                    size={12}
                                    color={COLOR_ICON_SUBTLE}
                                  />
                                </View>
                              </View>

                              <MiniCoverStack
                                imageAuthToken={imageAuthToken}
                                sources={sourceList
                                  .slice(0, 3)
                                  .map((source) => ({
                                    ...source,
                                    coverImage: resolveRenderCoverUri(
                                      source.coverImage,
                                    ),
                                  }))}
                              />
                            </View>
                          </TouchableOpacity>
                        );
                      })}
                    </View>
                  )}
                </NavHomeEntrance>
              </>
            )}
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
                    ? "No comics yet"
                    : "No sources yet"}
                </Text>
                <Text className="text-text-muted text-xs mt-1 leading-5">
                  {activeCollectionId === "visual-reading"
                    ? "ZIP/CBZ comics from your local library will appear here. Remote comic sources are not part of this phase."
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
                          coverImage={resolveRenderCoverUri(source.coverImage)}
                          imageAuthToken={imageAuthToken}
                          toneIndex={source.toneIndex}
                          typeLabel={
                            source.sourceType === "epub"
                              ? "EPUB"
                              : source.sourceType.toUpperCase()
                          }
                          problemLabel={source.isProblem ? "FAILED" : undefined}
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
                  This source may have been removed or is not available in the current collection.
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
                  <ActivityIndicator size="small" color={COLOR_ICON_PRIMARY} />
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
