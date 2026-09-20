import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentType,
} from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  ActivityIndicator,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { onlineManager, useQueryClient } from "@tanstack/react-query";
import { readingApi, sourcesApi } from "@lumoralingo/api";
import {
  hasSentenceStudyCapableUnits,
  selectReadingResumeSourceId,
  selectSentenceStudyResumeSourceId,
  pickStablePreviewSources,
  subscribeContentProgressChanged,
} from "@lumoralingo/shared";
import { useActiveMobilePersistenceScopeKey } from "../../../lib/useActiveMobilePersistenceScopeKey";
import { getMobileClientCache } from "../../../lib/mobileClientCache";
import { markReadingPreviewNavigationStart } from "../../reading/previewNavigationTiming";
import { mapBackendRouteToMobile } from "../../../utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../../../utils/analyticsTracker";
import { getMobileActionFailureFeedback } from "../../../utils/mobileActionFailure";
import { mobileRoutes } from "../../../navigation/routes";
import {
  mobileNavQueryKeys,
  useMobileNavContinueQuery,
  useMobileNavCollectionSourcesQuery,
  useMobileNavReadingSourcesQuery,
  useMobileNavSourceSummaryQuery,
} from "../queries";
import { useRefreshDashboardOnFocus } from "../useRefreshDashboardOnFocus";
import { useNavBackHandler } from "../useNavBackHandler";
import { useComicOcrItemJobs } from "../useComicOcrItemJobs";
import {
  getNoHistoryPrimaryPath,
  isNavFullyEmpty,
  PODCAST_SOURCE_ENTRY_PATH,
  resolveAssetUrl,
} from "../../../utils/navHelpers";
import {
  CoverCard,
  NoHistoryTaskHero,
  type NoHistoryTaskHeroAction,
} from "../../../components/nav/NavCards";
import {
  ContinueCardCopyMobile,
  getContinueCardSlotWidth,
  StackedContinueCardMobile,
} from "../stackedContinueCard";
import {
  NavSourceDetail,
  NavSourceResumeDock,
} from "../components/NavSourceDetail";
import { MobileNavBackdrop } from "../../../components/nav/MobileNavBackdrop";
import { HeaderBackButton } from "../../../components/ui";
import { mobileCollectionRenderers } from "../collectionRenderers";
import {
  NAV_SOURCE_GRID_COLUMN_GAP,
  NavSourceGrid,
} from "../components/NavSourceGrid";
import {
  NavHomeCollectionLoadingSkeleton,
  NavHomeLoadingSkeleton,
} from "../components/NavHomeSkeleton";
import { HomeCollectionRail } from "../components/HomeCollectionRail";
import { NavCoverAuthBoundary } from "../components/NavCoverAuthBoundary";
import {
  type CollectionId,
  type ContinueItem,
  type DashboardView,
  type EpubDetail,
  type EpubUnitsWithStatusResponse,
  type LearningMode,
  type SourceCard,
} from "../navTypes";
import {
  buildCollectionSources,
  buildContinueItems,
  buildMobileCollectionCounts,
  buildReadingSourceCards,
  buildSourceSummaryPreviewSources,
  buildSourceModes,
  shouldRefreshContinueForProgressSource,
  shouldShowSourceLoadingState,
} from "../navDashboardBuilders";
import {
  BookOpen,
  Download,
  Headphones,
  Images,
  ListMusic,
  Radio,
  ScanText,
  Search,
} from "lucide-react-native";
import { ForwardArrowIcon } from "../../../components/ui/DirectionalIcons";
import {
  getOcrJobLabelState,
  isActiveOcrJob,
} from "../../visual-reading/comicOcrJobState";
import {
  coverOverlayActionIconSize,
  coverOverlayActionStylesByTheme,
} from "../../sources/coverOverlayActionStyles";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../../theme/mobileThemeContext";
import { createThemedStyles } from "../../../theme/mobileTheme";

const COLLECTION_IDS: CollectionId[] = [
  "reading",
  "podcast",
  "audiobook",
  "visual-reading",
];

const COLLECTION_ICONS: Record<
  CollectionId,
  ComponentType<{ size?: number; color?: string }>
> = {
  reading: BookOpen,
  podcast: Radio,
  audiobook: Headphones,
  "visual-reading": Images,
};

const COLLECTION_SETUP_PATHS: Record<CollectionId, string> = {
  reading: mobileRoutes.tabSources({ tab: "library" }),
  podcast: mobileRoutes.podcastSearchTab(),
  audiobook: mobileRoutes.tabSources({ tab: "library" }),
  "visual-reading": mobileRoutes.visualReadingLibrary(),
};

const getComicOcrSourceId = (source: SourceCard) => `comic:${source.itemId}:0`;

const navScreenStyles = createThemedStyles(({ colors, themeId }) => ({
  collectionListContent: {
    paddingHorizontal: 20,
    paddingTop: 28,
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
  scrollContent: {
    paddingBottom: 120,
  },
  sourceCoverActionButton: {
    ...coverOverlayActionStylesByTheme[themeId].actionButton,
  },
  sourceCoverStatusBadge: {
    backgroundColor: colors.surface.card,
    borderColor: colors.border.default,
    borderRadius: 999,
    borderWidth: 1,
    bottom: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    position: "absolute",
    end: 8,
    zIndex: 5,
  },
  sourceCoverStatusText: {
    color: colors.text.secondary,
    fontSize: 10,
    fontWeight: "800",
    textTransform: "uppercase",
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
}));

function PodcastHubHints({ testID }: { testID: string }) {
  const { colors } = useMobileTheme();
  const themedNavScreenStyles = useThemedStyles(navScreenStyles);
  return (
    <View className="flex-row items-center gap-1" testID={testID}>
      <View style={themedNavScreenStyles.podcastHubHint}>
        <Search size={12} color={colors.text.muted} />
      </View>
      <View style={themedNavScreenStyles.podcastHubHint}>
        <Download size={12} color={colors.text.muted} />
      </View>
      <View style={themedNavScreenStyles.podcastHubHint}>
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

const retainedHomeStyles = StyleSheet.create({
  viewport: { flex: 1 },
  pane: { ...StyleSheet.absoluteFill },
  hidden: { opacity: 0 },
});

export default function NavScreen() {
  const cache = getMobileClientCache();
  const admission = useSyncExternalStore(
    useCallback((listener) => cache.subscribe(listener), [cache]),
    useCallback(() => cache.getAdmission(), [cache]),
  );
  return (
    <NavCoverAuthBoundary>
      <NavDashboard key={admission.epoch} />
    </NavCoverAuthBoundary>
  );
}

function NavDashboard() {
  const { t, formatMessage, formatter, locale } = useI18n();
  const { colors, surfaces, nativeWindFallbacks } = useMobileTheme();
  const collectionMeta = useMemo(
    () => ({
      reading: {
        title: t("navigation:dashboard.collections.reading.title"),
        subtitle: t("navigation:dashboard.collections.reading.subtitle"),
        description: t("navigation:dashboard.collections.reading.description"),
        icon: COLLECTION_ICONS.reading,
      },
      podcast: {
        title: t("navigation:dashboard.collections.podcast.title"),
        subtitle: t("navigation:dashboard.collections.podcast.subtitle"),
        description: t("navigation:dashboard.collections.podcast.description"),
        icon: COLLECTION_ICONS.podcast,
      },
      audiobook: {
        title: t("navigation:dashboard.collections.audiobook.title"),
        subtitle: t("navigation:dashboard.collections.audiobook.subtitle"),
        description: t(
          "navigation:dashboard.collections.audiobook.description",
        ),
        icon: COLLECTION_ICONS.audiobook,
      },
      "visual-reading": {
        title: t("navigation:dashboard.collections.visualReading.title"),
        subtitle: t("navigation:dashboard.collections.visualReading.subtitle"),
        description: t(
          "navigation:dashboard.collections.visualReading.description",
        ),
        icon: COLLECTION_ICONS["visual-reading"],
      },
    }),
    [locale, t],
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
        setupPath: COLLECTION_SETUP_PATHS.reading,
        browseActionLabel: t("navigation:dashboard.empty.reading.browse"),
        browseDescription,
        heroLabel: t("navigation:dashboard.empty.reading.hero"),
      },
      podcast: {
        setupDescription: t("navigation:dashboard.empty.podcast.description"),
        setupActionLabel: t("navigation:dashboard.empty.podcast.setup"),
        setupPath: COLLECTION_SETUP_PATHS.podcast,
        browseActionLabel: t("navigation:dashboard.empty.podcast.browse"),
        browseDescription,
        heroLabel: t("navigation:dashboard.empty.podcast.hero"),
      },
      audiobook: {
        setupDescription: t("navigation:dashboard.empty.audiobook.description"),
        setupActionLabel: t("navigation:dashboard.empty.audiobook.setup"),
        setupPath: COLLECTION_SETUP_PATHS.audiobook,
        browseActionLabel: t("navigation:dashboard.empty.audiobook.browse"),
        browseDescription,
        heroLabel: t("navigation:dashboard.empty.audiobook.hero"),
      },
      "visual-reading": {
        setupDescription: t(
          "navigation:dashboard.empty.visualReading.description",
        ),
        setupActionLabel: t("navigation:dashboard.empty.visualReading.setup"),
        setupPath: COLLECTION_SETUP_PATHS["visual-reading"],
        browseActionLabel: t("navigation:dashboard.empty.visualReading.browse"),
        browseDescription,
        heroLabel: t("navigation:dashboard.empty.visualReading.hero"),
      },
    } satisfies Record<
      CollectionId,
      {
        setupDescription: string;
        setupActionLabel: string;
        setupPath: string;
        browseActionLabel: string;
        browseDescription: (count: number) => string;
        heroLabel: string;
      }
    >;
  }, [formatter, locale, t]);
  const themedNavScreenStyles = useThemedStyles(navScreenStyles);
  const router = useRouter();
  const queryClient = useQueryClient();
  const routeParams = useLocalSearchParams<{
    collection?: string | string[];
  }>();
  const accountCacheScopeKey = useActiveMobilePersistenceScopeKey();
  const { width: viewportWidth } = useWindowDimensions();

  const contentWidth = Math.max(280, viewportWidth - 32);
  const continueCardWidth = Math.min(182, Math.max(150, contentWidth * 0.46));
  const continueLoadingMinHeight = continueCardWidth * 1.5 + 48;
  const sourceCardWidth = Math.max(
    120,
    (contentWidth - NAV_SOURCE_GRID_COLUMN_GAP) / 2,
  );
  const [view, setView] = useState<DashboardView>("home");
  const [activeCollectionId, setActiveCollectionId] =
    useState<CollectionId | null>(null);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [isNavScreenFocused, setIsNavScreenFocused] = useState(false);

  const [epubDetails, setEpubDetails] = useState<Record<string, EpubDetail>>(
    {},
  );
  const epubDetailRequestsRef = useRef<Set<string>>(new Set());
  const [sourcePreviewSeed] = useState(() =>
    Math.floor(Math.random() * 0x100000000),
  );
  const collectionScrollOffsetsRef = useRef<
    Partial<Record<CollectionId, number>>
  >({});
  const readingPageFetchInFlightRef = useRef(false);
  const routeCollectionId = parseRouteCollectionId(routeParams.collection);

  useEffect(() => {
    trackScreenView("nav_dashboard", {
      dashboard_view: view,
      collection_id: activeCollectionId || undefined,
      source_id: activeSourceId || undefined,
    });
  }, [activeCollectionId, activeSourceId, view]);

  useFocusEffect(
    useCallback(() => {
      setIsNavScreenFocused(true);
      return () => {
        setIsNavScreenFocused(false);
      };
    }, []),
  );

  useEffect(() => {
    setView(routeCollectionId ? "collection" : "home");
    setActiveCollectionId(routeCollectionId);
    setActiveSourceId(null);
    setEpubDetails({});
    collectionScrollOffsetsRef.current = {};
  }, [accountCacheScopeKey, routeCollectionId]);

  const continueQuery = useMobileNavContinueQuery(accountCacheScopeKey);
  const sourceSummaryQuery =
    useMobileNavSourceSummaryQuery(accountCacheScopeKey);
  const activeCollectionQueryId =
    view === "collection" || view === "source" ? activeCollectionId : null;
  const isReadingCollection = activeCollectionQueryId === "reading";
  const sourcesQuery = useMobileNavCollectionSourcesQuery(
    accountCacheScopeKey,
    activeCollectionQueryId,
    Boolean(activeCollectionQueryId) && !isReadingCollection,
  );
  const readingSourcesQuery = useMobileNavReadingSourcesQuery(
    accountCacheScopeKey,
    isReadingCollection,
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
        const resumeSourceId = selectReadingResumeSourceId(units);
        const resumeStudySourceId = selectSentenceStudyResumeSourceId(units);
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

  const continueRecords = continueQuery.data ?? [];
  const readingSourceCards = useMemo(() => {
    const seenSourceIds = new Set<string>();
    return (readingSourcesQuery.data?.pages ?? []).flatMap((page) =>
      buildReadingSourceCards({
        assetUrlResolver: resolveAssetUrl,
        epubDetails,
        formatNumber: formatter.formatNumber,
        items: page.source?.items ?? [],
        t,
      })
        .filter((source) => {
          if (seenSourceIds.has(source.id)) return false;
          seenSourceIds.add(source.id);
          return true;
        })
        .map((source) => ({
          ...source,
          toneIndex: page.offset + source.toneIndex,
        })),
    );
  }, [epubDetails, formatter, readingSourcesQuery.data?.pages, t]);
  const podcastFeeds = sourcesQuery.data?.podcastFeeds ?? [];
  const collectionDetailSummary = sourcesQuery.data?.sourceSummary ?? null;
  const sourceSummary = sourceSummaryQuery.data ?? null;
  const hasFullSourceData = isReadingCollection
    ? Boolean(readingSourcesQuery.data)
    : Boolean(sourcesQuery.data);

  const sourceSummaryPreviewSources = useMemo<
    Record<CollectionId, SourceCard[]>
  >(
    () =>
      buildSourceSummaryPreviewSources({
        assetUrlResolver: resolveAssetUrl,
        epubDetails,
        formatNumber: formatter.formatNumber,
        summary: sourceSummary,
        t,
      }),
    [epubDetails, formatter, sourceSummary, t],
  );

  const collectionSources = useMemo<Record<CollectionId, SourceCard[]>>(() => {
    const detailedSources = buildCollectionSources({
      assetUrlResolver: resolveAssetUrl,
      formatNumber: formatter.formatNumber,
      podcastFeeds,
      t,
    });

    if (activeCollectionQueryId === "reading") {
      return {
        ...detailedSources,
        reading: readingSourceCards,
      };
    }

    if (!activeCollectionQueryId || !collectionDetailSummary) {
      return detailedSources;
    }

    const summarySources = buildSourceSummaryPreviewSources({
      assetUrlResolver: resolveAssetUrl,
      epubDetails,
      formatNumber: formatter.formatNumber,
      summary: collectionDetailSummary,
      t,
    });

    return {
      ...detailedSources,
      [activeCollectionQueryId]: summarySources[activeCollectionQueryId],
    };
  }, [
    activeCollectionQueryId,
    collectionDetailSummary,
    epubDetails,
    formatter,
    podcastFeeds,
    readingSourceCards,
    t,
  ]);

  const collectionCounts = useMemo<Record<CollectionId, number>>(() => {
    return buildMobileCollectionCounts(sourceSummary);
  }, [sourceSummary]);

  const collections = useMemo(
    () =>
      COLLECTION_IDS.map((id) => ({
        id,
        ...collectionMeta[id],
        count: collectionCounts[id] || 0,
      })),
    [collectionCounts, collectionMeta],
  );

  const homePreviewSources = useMemo<Record<CollectionId, SourceCard[]>>(() => {
    const previewSources = sourceSummaryPreviewSources;
    return {
      reading: pickStablePreviewSources(
        previewSources.reading,
        12,
        sourcePreviewSeed,
      ),
      podcast: pickStablePreviewSources(
        previewSources.podcast,
        12,
        sourcePreviewSeed,
      ),
      audiobook: pickStablePreviewSources(
        previewSources.audiobook,
        12,
        sourcePreviewSeed,
      ),
      "visual-reading": pickStablePreviewSources(
        previewSources["visual-reading"],
        12,
        sourcePreviewSeed,
      ),
    };
  }, [sourcePreviewSeed, sourceSummaryPreviewSources]);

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

  const visualReadingOcrSourceIds = useMemo(
    () =>
      activeCollectionId === "visual-reading"
        ? (collectionSources["visual-reading"] || [])
            .filter(
              (source) => source.sourceType === "comic" && !source.isProblem,
            )
            .map(getComicOcrSourceId)
        : [],
    [activeCollectionId, collectionSources],
  );
  const {
    data: {
      jobsBySourceId: ocrJobsBySourceId,
      startingSourceIds: startingOcrSourceIds,
    },
    actions: { startJob: startOcrJob },
  } = useComicOcrItemJobs({ sourceIds: visualReadingOcrSourceIds });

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
      formatNumber: formatter.formatNumber,
      t,
    });
  }, [continueRecords, formatter, t]);
  const continueCardLayoutStyles = useMemo(() => {
    const slotStyles = new Map<string, { width: number }>();
    for (const item of continueItems) {
      slotStyles.set(item.id, {
        width: getContinueCardSlotWidth(item, continueCardWidth),
      });
    }
    return {
      content: { alignSelf: "center" as const, width: continueCardWidth },
      slots: slotStyles,
    };
  }, [continueCardWidth, continueItems]);
  const hasSourceData = Boolean(sourceSummary);
  const isNoHistoryAndAllSourcesEmpty =
    hasSourceData &&
    isNavFullyEmpty({
      continueItemsCount: continueItems.length,
      collectionCounts,
    });

  const resolveRenderCoverUri = useCallback((uri?: string) => uri, []);

  const openPath = useCallback(
    (path: string, origin?: string) => {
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
      openPath(collectionEmptyMeta[collectionId].setupPath, "collection_setup");
    },
    [openPath],
  );

  const goHome = useCallback(() => {
    collectionScrollOffsetsRef.current = {};
    setView("home");
    setActiveCollectionId(null);
    setActiveSourceId(null);
  }, []);

  const openCollection = useCallback(
    (collectionId: CollectionId) => {
      if (collectionId === "podcast") {
        openPath(PODCAST_SOURCE_ENTRY_PATH, "collection_card");
        return;
      }

      collectionScrollOffsetsRef.current[collectionId] = 0;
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

      if (view !== "collection" || activeCollectionId !== source.collectionId) {
        collectionScrollOffsetsRef.current[source.collectionId] = 0;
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
    [activeCollectionId, ensureEpubDetail, openPath, view],
  );

  const handleCollectionScrollOffsetChange = useCallback(
    (offset: number) => {
      if (view !== "collection" || !activeCollectionId) return;
      collectionScrollOffsetsRef.current[activeCollectionId] = offset;
    },
    [activeCollectionId, view],
  );

  const startVisualReadingOcrJob = useCallback(
    async (source: SourceCard) => {
      const job = await startOcrJob(getComicOcrSourceId(source));
      if (!job) return;

      trackEvent({
        event_name: "nav_visual_reading_start_comic_ocr_job",
        module: "nav",
        action: "start_comic_ocr_job",
        source_type: "comic",
        content_id: source.itemId,
        attributes: { status: job.status, total_targets: job.total_targets },
      });
    },
    [startOcrJob],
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
          accessibilityLabel={t(
            "navigation:dashboard.visualReading.ocrStartA11y",
            {
              title: source.title,
            },
          )}
          accessibilityRole="button"
          activeOpacity={0.85}
          disabled={isBusy}
          onPress={(event) => {
            event?.stopPropagation?.();
            void startVisualReadingOcrJob(source);
          }}
          style={themedNavScreenStyles.sourceCoverActionButton}
        >
          {isBusy ? (
            <ActivityIndicator size="small" color={colors.text.primary} />
          ) : (
            <ScanText
              size={coverOverlayActionIconSize}
              color={colors.text.inverse}
            />
          )}
        </TouchableOpacity>
      );
    },
    [
      colors,
      ocrJobsBySourceId,
      startVisualReadingOcrJob,
      startingOcrSourceIds,
      themedNavScreenStyles,
    ],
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
      const labelState = getOcrJobLabelState(
        ocrJobsBySourceId[sourceId],
        false,
      );
      const label = startingOcrSourceIds[sourceId]
        ? t("content:comic.ocrWorking")
        : labelState
          ? t(
              labelState.kind === "queued"
                ? "content:comic.ocrQueued"
                : labelState.kind === "processing"
                  ? "content:comic.ocrProgress"
                  : labelState.kind === "failed"
                    ? "content:comic.ocrFailed"
                    : labelState.kind === "ready"
                      ? "content:comic.ocrJobReady"
                      : labelState.kind === "cancelled"
                        ? "content:comic.ocrCancelled"
                        : "content:comic.ocrWholeComic",
              {
                progress:
                  labelState.kind === "processing"
                    ? formatter.formatNumber(labelState.progressPercent / 100, {
                        style: "percent",
                      })
                    : undefined,
              },
            )
          : null;
      if (!label) return null;

      return (
        <View style={themedNavScreenStyles.sourceCoverStatusBadge}>
          <Text style={themedNavScreenStyles.sourceCoverStatusText}>
            {label}
          </Text>
        </View>
      );
    },
    [
      formatter,
      ocrJobsBySourceId,
      startingOcrSourceIds,
      t,
      themedNavScreenStyles,
    ],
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
            id: "sources",
            label: t("navigation:dashboard.actions.openSources"),
            onPress: () => openSetupDestination("reading"),
          },
          {
            id: "visual-reading",
            label: t("navigation:dashboard.actions.openVisualReading"),
            onPress: () => openSetupDestination("visual-reading"),
          },
        ],
      };
    }

    if (hasSourceData) {
      const actions: NoHistoryTaskHeroAction[] = [];
      for (const collectionId of COLLECTION_IDS) {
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
      actions: [
        {
          id: "reading",
          label: t("navigation:dashboard.actions.startReading"),
          onPress: () => handleNoHistoryPrimaryStart("reading"),
          variant: "primary",
        },
        {
          id: "podcast",
          label: t("navigation:dashboard.actions.startPodcast"),
          onPress: () => handleNoHistoryPrimaryStart("podcast"),
        },
        {
          id: "audiobook",
          label: t("navigation:dashboard.actions.startAudiobook"),
          onPress: () => handleNoHistoryPrimaryStart("audiobook"),
        },
      ],
    };
  })();

  const sourceModes = useMemo<LearningMode[]>(() => {
    return buildSourceModes({ activeSource, epubDetails, t });
  }, [activeSource, epubDetails, locale, t]);
  const resumeMode = sourceModes.find((mode) => mode.id === "resume-last");
  const handleOpenSourceMode = useCallback(
    (mode: LearningMode) => {
      if (!activeSource) return;
      trackEvent({
        event_name: "nav_open_source_mode",
        module: "nav",
        action: "open_source_mode",
        source_type: activeSource.sourceType,
        content_id: activeSource.itemId,
        attributes: { mode_id: mode.id, path: mode.path },
      });
      openPath(mode.path, "source_mode");
    },
    [activeSource, openPath],
  );

  const isOnline = useSyncExternalStore(
    (listener) => onlineManager.subscribe(listener),
    () => onlineManager.isOnline(),
    () => true,
  );
  const continueLoading =
    !continueQuery.data &&
    (continueQuery.isLoading || continueQuery.isFetching);
  const continueError =
    !continueQuery.data && !continueLoading ? continueQuery.error : null;
  const loading =
    !accountCacheScopeKey ||
    (continueLoading && !sourceSummary && !sourceSummaryQuery.error);
  const error = !sourceSummary ? continueError : null;
  const homeSourcesLoading =
    Boolean(accountCacheScopeKey) &&
    sourceSummaryQuery.isLoading &&
    !sourceSummary;
  const homeSourcesError = !sourceSummary ? sourceSummaryQuery.error : null;
  const collectionSourcesLoading =
    Boolean(accountCacheScopeKey) &&
    (isReadingCollection
      ? readingSourcesQuery.isLoading && !readingSourcesQuery.data
      : sourcesQuery.isLoading && !sourcesQuery.data);
  const collectionSourcesError = isReadingCollection
    ? !readingSourcesQuery.data
      ? readingSourcesQuery.error
      : null
    : !sourcesQuery.data
      ? sourcesQuery.error
      : null;
  // A requested next page may need recovery; an automatic refresh must not
  // announce cache health beside an already usable list.
  const readingRefreshError =
    isReadingCollection &&
    readingSourcesQuery.data &&
    readingSourcesQuery.isFetchNextPageError
      ? readingSourcesQuery.error
      : null;
  const sourceViewLoading = shouldShowSourceLoadingState({
    activeSource,
    hasFullSourceData,
    hasSourceDataError: Boolean(collectionSourcesError),
    isSourceDataLoading: collectionSourcesLoading,
    view,
  });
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
  const handleLoadMoreCollectionSources = useCallback(() => {
    if (
      !isReadingCollection ||
      !readingSourcesQuery.hasNextPage ||
      readingSourcesQuery.error ||
      readingSourcesQuery.isFetchingNextPage ||
      readingPageFetchInFlightRef.current
    ) {
      return;
    }

    readingPageFetchInFlightRef.current = true;
    void readingSourcesQuery.fetchNextPage().then(
      () => {
        readingPageFetchInFlightRef.current = false;
      },
      () => {
        readingPageFetchInFlightRef.current = false;
      },
    );
  }, [
    isReadingCollection,
    readingSourcesQuery.fetchNextPage,
    readingSourcesQuery.hasNextPage,
    readingSourcesQuery.error,
    readingSourcesQuery.isFetchingNextPage,
  ]);
  const refetchCollectionSources = useCallback(() => {
    if (isReadingCollection) {
      void readingSourcesQuery.refetch();
      return;
    }
    void sourcesQuery.refetch();
  }, [isReadingCollection, readingSourcesQuery.refetch, sourcesQuery.refetch]);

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
  const downloadsRecoveryAction =
    view === "home" ? (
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
    ) : null;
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
        onPress={() => {
          void refetchContinue();
          void sourceSummaryQuery.refetch();
        }}
      >
        <Text className="text-text-secondary text-[11px] font-bold uppercase">
          {t("common:actions.retry")}
        </Text>
      </TouchableOpacity>
      {downloadsRecoveryAction}
    </View>
  ) : null;
  const collectionHeader = activeCollection ? (
    <View
      className="mb-5 mt-3 flex-row items-center"
      testID="nav-collection-header"
    >
      <HeaderBackButton
        accessibilityLabel={t("navigation:actions.goHome")}
        className="-ml-2 mr-1"
        onPress={goBack}
        testID="nav-collection-back-button"
      />

      <View className="flex-1">
        <Text className="text-text-primary text-[32px] font-bold tracking-tight">
          {activeCollection.title}
        </Text>
      </View>
    </View>
  ) : null;

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-surface-canvas"
      style={surfaces.page}
    >
      <MobileNavBackdrop />

      <View style={retainedHomeStyles.viewport}>
        {shouldRenderVirtualizedCollection ? (
          <NavSourceGrid
            initialScrollOffset={
              activeCollectionId
                ? (collectionScrollOffsetsRef.current[activeCollectionId] ?? 0)
                : 0
            }
            onScrollOffsetChange={handleCollectionScrollOffsetChange}
            onEndReached={
              isReadingCollection ? handleLoadMoreCollectionSources : undefined
            }
            isLoadingMore={
              isReadingCollection && readingSourcesQuery.isFetchingNextPage
            }
            sources={activeCollectionSources}
            sourceCardWidth={sourceCardWidth}
            resolveRenderCoverUri={resolveRenderCoverUri}
            onOpenSource={openSource}
            renderSourceCard={activeCollectionRenderer?.renderSourceCard}
            renderCoverActions={renderVisualReadingCoverActions}
            renderCoverStatus={renderVisualReadingCoverStatus}
            ListHeaderComponent={collectionHeader}
            ListFooterComponent={
              readingRefreshError ? (
                <View
                  className="border border-border-default rounded-2xl p-4 mt-4"
                  style={nativeWindFallbacks.borderDefault}
                >
                  <Text className="text-text-muted text-xs leading-5">
                    {formatSourcesFailureMessage(readingRefreshError)}
                  </Text>
                  <TouchableOpacity
                    accessibilityRole="button"
                    testID="nav-reading-cache-retry"
                    className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default"
                    style={nativeWindFallbacks.borderDefault}
                    onPress={() => {
                      if (readingSourcesQuery.isFetchNextPageError)
                        void readingSourcesQuery.fetchNextPage();
                      else void readingSourcesQuery.refetch();
                    }}
                  >
                    <Text className="text-text-secondary text-[11px] font-bold uppercase">
                      {t("navigation:dashboard.actions.retrySources")}
                    </Text>
                  </TouchableOpacity>
                </View>
              ) : null
            }
            contentContainerStyle={themedNavScreenStyles.collectionListContent}
            style={surfaces.pageBackground}
          />
        ) : null}
        {/* Keep native geometry as well as React instances: display:none would
            zero image/list sizes and can clear decoded covers on Android. */}
        <View
          testID="mobile-home-viewport"
          collapsable={false}
          style={[
            retainedHomeStyles.pane,
            view !== "home" && retainedHomeStyles.hidden,
          ]}
          pointerEvents={view === "home" ? "auto" : "none"}
          accessibilityElementsHidden={view !== "home"}
          importantForAccessibility={
            view === "home" ? "auto" : "no-hide-descendants"
          }
        >
          <ScrollView
            testID="mobile-home-scroll"
            className="relative flex-1 px-5 pt-7"
            style={surfaces.pageBackground}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={themedNavScreenStyles.scrollContent}
          >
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
                {/* Keep retained Home sections stationary when tab focus returns. */}
                <View>
                  <View className="mb-2 mt-3">
                    <Text className="text-text-primary text-2xl font-bold tracking-tight">
                      {t("navigation:dashboard.home.continueTitle")}
                    </Text>
                  </View>

                  {continueError ? (
                    <View testID="mobile-home-continue-error">
                      <Text className="text-text-muted text-xs mt-1 leading-5">
                        {t("navigation:dashboard.errors.homeMessage")}
                      </Text>
                      <TouchableOpacity
                        onPress={() => {
                          void refetchContinue();
                        }}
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
                        themedNavScreenStyles.continueLoadingFrame,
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
                      contentContainerStyle={
                        themedNavScreenStyles.continueRailContent
                      }
                    >
                      {continueItems.slice(0, 5).map((item, index) => {
                        const path = mapBackendRouteToMobile(item.path);

                        return (
                          <View
                            key={item.id}
                            style={[
                              themedNavScreenStyles.continueCardSlot,
                              continueCardLayoutStyles.slots.get(item.id),
                            ]}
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
                              <View style={continueCardLayoutStyles.content}>
                                <StackedContinueCardMobile
                                  item={item}
                                  isActive={
                                    isNavScreenFocused && view === "home"
                                  }
                                  recyclingKey={item.id}
                                  resolveCoverUri={resolveRenderCoverUri}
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
                        onPress={() => {
                          void sourceSummaryQuery.refetch();
                        }}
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
          </ScrollView>
        </View>

        {view !== "home" && !shouldRenderVirtualizedCollection ? (
          <ScrollView
            className="relative flex-1 px-5 pt-7"
            style={surfaces.pageBackground}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={themedNavScreenStyles.scrollContent}
          >
            {dashboardStatus}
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
                      {t("navigation:dashboard.errors.sourcesTitle")}
                    </Text>
                    <Text className="text-text-muted text-xs mt-1 leading-5">
                      {formatSourcesFailureMessage(collectionSourcesError)}
                    </Text>
                    <TouchableOpacity
                      className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-surface-raised"
                      style={nativeWindFallbacks.borderDefault}
                      onPress={refetchCollectionSources}
                    >
                      <Text className="text-text-secondary text-[11px] font-bold uppercase">
                        {t("navigation:dashboard.actions.retrySources")}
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
                        ? t("navigation:dashboard.visualReading.emptyTitle")
                        : t("navigation:dashboard.source.noneTitle")}
                    </Text>
                    <Text className="text-text-muted text-xs mt-1 leading-5">
                      {activeCollectionId === "visual-reading"
                        ? t("navigation:dashboard.visualReading.emptyMessage")
                        : t("navigation:dashboard.source.noneMessage")}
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
                          ? t("navigation:dashboard.actions.openVisualReading")
                          : t("navigation:dashboard.actions.openSources")}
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
                              toneIndex={source.toneIndex}
                              typeLabel={
                                source.sourceType === "epub"
                                  ? "EPUB"
                                  : source.sourceType.toUpperCase()
                              }
                              problemLabel={
                                source.isProblem
                                  ? t("navigation:dashboard.source.failed")
                                  : undefined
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
                <HeaderBackButton
                  accessibilityLabel={t(
                    "navigation:dashboard.source.backToSources",
                  )}
                  className="-ml-2 mb-1 mt-3"
                  onPress={goBack}
                  testID="nav-source-back-button"
                />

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
                      {t("navigation:dashboard.errors.sourcesTitle")}
                    </Text>
                    <Text className="text-text-muted text-xs mt-1 leading-5">
                      {formatSourcesFailureMessage(collectionSourcesError)}
                    </Text>
                    <TouchableOpacity
                      className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-surface-raised"
                      style={nativeWindFallbacks.borderDefault}
                      onPress={refetchCollectionSources}
                    >
                      <Text className="text-text-secondary text-[11px] font-bold uppercase">
                        {t("navigation:dashboard.actions.retrySources")}
                      </Text>
                    </TouchableOpacity>
                  </View>
                ) : (
                  <View
                    className="bg-surface-card border border-border-default rounded-2xl p-4 mt-4"
                    style={nativeWindFallbacks.borderDefault}
                  >
                    <Text className="text-text-primary font-semibold">
                      {t("navigation:dashboard.errors.sourceNotFoundTitle")}
                    </Text>
                    <Text className="text-text-muted text-xs mt-1 leading-5">
                      {t("navigation:dashboard.errors.sourceNotFoundMessage")}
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
                <HeaderBackButton
                  accessibilityLabel={t(
                    "navigation:dashboard.source.backToSources",
                  )}
                  className="-ml-2 mb-1 mt-3"
                  onPress={goBack}
                  testID="nav-source-back-button"
                />

                <NavSourceDetail
                  collectionTitle={collectionMeta[activeCollectionId].title}
                  epubDetailLoading={Boolean(
                    activeSource.sourceType === "epub" &&
                    epubDetails[activeSource.itemId]?.loading,
                  )}
                  onOpenMode={handleOpenSourceMode}
                  resolveCoverUri={resolveRenderCoverUri}
                  source={activeSource}
                  sourceModes={sourceModes}
                />
              </>
            ) : null}
          </ScrollView>
        ) : null}
      </View>

      {!loading &&
      !error &&
      view === "source" &&
      activeSource &&
      activeCollectionId &&
      !activeSource.isProblem &&
      resumeMode ? (
        <NavSourceResumeDock
          key={resumeMode.path}
          onOpenMode={handleOpenSourceMode}
          resumeMode={resumeMode}
        />
      ) : null}
    </SafeAreaView>
  );
}
