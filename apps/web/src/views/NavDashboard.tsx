import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { sourcesApi, type SourceDiscoverItem } from "@lumoralingo/api";
import {
  hasSentenceStudyCapableUnits,
  selectSentenceStudyResumeSourceId,
  pickRandomPreviewSources,
  subscribeContentProgressChanged,
} from "@lumoralingo/shared";
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Headphones,
  Images,
  Loader2,
  Radio,
} from "lucide-react";

import {
  getContinueItems,
  getComicCatalog,
  getDiscoverSources,
  getDownloads,
  getEpubCatalog,
  getEpubUnitsWithStatus,
  getPodcastFeeds,
  getPracticeToday,
  getSourceSummary,
  getSubscriptionShelf,
  getSubscriptions,
} from "../api/navDashboard";
import * as podcastApi from "../api/podcast";
import AppTopNav from "../components/layout/AppTopNav";
import { APP_TOP_NAV_TABS } from "../components/layout/appTopNavConfig";
import { getUnifiedArticleActivityTimestamp } from "../components/shared/articleMetricLabel";
import MarqueeDiscoverRail, {
  type MarqueePodcastItem,
  type MarqueeSubscribePayload,
} from "../components/nav/MarqueeDiscoverRail";
import NavNoHistoryTaskHero from "../components/nav/NavNoHistoryTaskHero";
import { getNoHistoryPrimaryPath } from "../utils/navNoHistoryRouting";
import { isNavFullyEmpty } from "../utils/navEmptyState";
import {
  applyDashboardRequestError,
  finishDashboardRequestLoading,
  isCurrentDashboardRequest,
} from "./navDashboard/dashboardRequestState";
import {
  loadDashboardHomeBootstrap,
} from "./navDashboard/loadDashboardBootstrap";
import { getNavShelfCoverHydrationTargets } from "./navDashboard/shelfCoverHydration";
import { preloadPodcastRoute } from "./navDashboard/podcastRoutePreload";
import { reserveEpubDetailRequest } from "./navDashboard/epubDetailRequests";
import {
  backButtonClass,
  CoverCard,
  CoverArtwork,
  elevatedCardClass,
  withTone,
} from "./navDashboard/coverCard";
import {
  NavDashboardLoadingSkeleton,
  NavSourcesLoadingSkeleton,
} from "./navDashboard/NavDashboardSkeleton";
import { buildContinueItems } from "./navDashboard/continueItems";
import {
  buildCollectionSources,
  buildEpubCatalogMetaMap,
  buildEpubCoverMap,
  buildSourceSummaryPreviewSources,
  safeTitle,
} from "./navDashboard/sourceCards";
import { buildSourceModes } from "./navDashboard/sourceModes";
import type {
  CollectionId,
  ComicCatalogItem,
  ContinueApiItem,
  ContinueItem,
  DashboardView,
  DownloadItem,
  EpubCatalogMeta,
  EpubCatalogItem,
  EpubDetail,
  LearningMode,
  PodcastFeedItem,
  PodcastTrendingRaw,
  ShelfItem,
  SourceCard,
  SourceSummaryResponse,
  SubscriptionItem,
  UnitItem,
} from "./navDashboard/types";
import type { PracticeTodayResponse } from "./practice/types";

const PODCAST_SOURCE_ENTRY_PATH = "/podcast?from=nav&collection=podcast";
const SHELF_CACHE_TTL_MS = 5 * 60 * 1000;

const usesSubscriptionShelf = (sourceType: string) =>
  sourceType === "reading" || sourceType === "audiobook";

let navShelfCache: {
  expiresAt: number;
  shelfBySubscription: Record<number, ShelfItem[]>;
} | null = null;

const COLLECTION_META: Record<
  CollectionId,
  {
    title: string;
    subtitle: string;
    description: string;
    icon: ComponentType<{ className?: string }>;
  }
> = {
  reading: {
    title: "Reading Sources",
    subtitle: "EPUB books and articles",
    description: "先选书，再进章节列表选择文章或句子学习。",
    icon: BookOpen,
  },
  podcast: {
    title: "Podcast Sources",
    subtitle: "Subscribed channels",
    description: "原生音频优先，缺时间轴字幕时可转录生成。",
    icon: Radio,
  },
  audiobook: {
    title: "Audiobook Sources",
    subtitle: "Narrated books",
    description: "原生音频或时间轴字幕统一在来源内切换。",
    icon: Headphones,
  },
  "visual-reading": {
    title: "Visual Reading",
    subtitle: "Image-based stories and comics",
    description: "Image-based stories and comics with saved page progress.",
    icon: Images,
  },
};

const mergeShelfItemsWithCoverPayload = (
  currentItems: ShelfItem[],
  coveredItems: ShelfItem[],
): ShelfItem[] => {
  if (currentItems.length === 0 || coveredItems.length === 0) {
    return currentItems;
  }

  const coverByItemId = new Map<string, string>();
  for (const item of coveredItems) {
    const cover =
      typeof item.cover_url === "string" ? item.cover_url.trim() : "";
    if (!cover) {
      continue;
    }
    if (!item.item_id) {
      continue;
    }
    coverByItemId.set(item.item_id, cover);
  }

  if (coverByItemId.size === 0) {
    return currentItems;
  }

  let changed = false;
  const merged = currentItems.map((item) => {
    if (typeof item.cover_url === "string" && item.cover_url.trim()) {
      return item;
    }
    const nextCover = coverByItemId.get(item.item_id);
    if (!nextCover) {
      return item;
    }
    changed = true;
    return {
      ...item,
      cover_url: nextCover,
    };
  });

  return changed ? merged : currentItems;
};

export default function NavDashboard() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [activeTab, setActiveTab] =
    useState<(typeof APP_TOP_NAV_TABS)[number]["id"]>("home");
  const [view, setView] = useState<DashboardView>("home");
  const [activeCollectionId, setActiveCollectionId] =
    useState<CollectionId | null>(null);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [podcastRouteOpening, setPodcastRouteOpening] = useState(false);

  const [loading, setLoading] = useState(true);
  const [sourceSummaryLoading, setSourceSummaryLoading] = useState(true);
  const [sourceSummaryLoaded, setSourceSummaryLoaded] = useState(false);
  const [sourcesLoading, setSourcesLoading] = useState(false);
  const [sourcesLoaded, setSourcesLoaded] = useState(false);
  const [shelfLoading, setShelfLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sourcesError, setSourcesError] = useState<string | null>(null);

  const [sourceSummary, setSourceSummary] =
    useState<SourceSummaryResponse | null>(null);
  const [subscriptions, setSubscriptions] = useState<SubscriptionItem[]>([]);
  const [podcastFeeds, setPodcastFeeds] = useState<PodcastFeedItem[]>([]);
  const [shelfBySubscription, setShelfBySubscription] = useState<
    Record<number, ShelfItem[]>
  >({});
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [epubCoverByItemId, setEpubCoverByItemId] = useState<
    Record<string, string>
  >({});
  const [epubCatalogMetaByItemId, setEpubCatalogMetaByItemId] = useState<
    Record<string, EpubCatalogMeta>
  >({});
  const [comicCatalog, setComicCatalog] = useState<ComicCatalogItem[]>([]);
  const [continueRecords, setContinueRecords] = useState<ContinueApiItem[]>([]);
  const [practiceToday, setPracticeToday] =
    useState<PracticeTodayResponse | null>(null);
  const [sourcePreviewRefreshKey, setSourcePreviewRefreshKey] = useState(0);
  const [discoverSources, setDiscoverSources] = useState<SourceDiscoverItem[]>(
    [],
  );
  const [trendingPodcasts, setTrendingPodcasts] = useState<
    MarqueePodcastItem[]
  >([]);
  const [discoverLoading, setDiscoverLoading] = useState(false);
  const [discoverError, setDiscoverError] = useState<string | null>(null);
  const [emptyRailHeight, setEmptyRailHeight] = useState<number | null>(null);
  const [showNoHistoryDiscoverRail, setShowNoHistoryDiscoverRail] =
    useState(false);
  const emptyRailHostRef = useRef<HTMLElement | null>(null);
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const dashboardRequestVersionRef = useRef(0);
  const sourceRequestVersionRef = useRef(0);
  const shelfRequestVersionRef = useRef(0);

  const [epubDetails, setEpubDetails] = useState<Record<string, EpubDetail>>(
    {},
  );
  const epubDetailsRef = useRef<Record<string, EpubDetail>>({});
  const reservedEpubDetailRequestsRef = useRef<Set<string>>(new Set());

  const refreshSourcePreviews = useCallback(() => {
    setSourcePreviewRefreshKey((value) => value + 1);
  }, []);

  const loadShelfForSubscriptions = useCallback(
    async (
      subItems: SubscriptionItem[],
      options?: { skipNetworkWhenFresh?: boolean },
    ) => {
      const shelfSubItems = subItems.filter((sub) =>
        usesSubscriptionShelf(sub.source_type),
      );

      if (shelfSubItems.length === 0) {
        setShelfBySubscription({});
        setShelfLoading(false);
        navShelfCache = {
          expiresAt: Date.now() + SHELF_CACHE_TTL_MS,
          shelfBySubscription: {},
        };
        return;
      }

      const now = Date.now();
      const cacheStillFresh =
        navShelfCache !== null && navShelfCache.expiresAt > now;
      const cacheCoversSubscriptions =
        cacheStillFresh &&
        shelfSubItems.every((sub) =>
          Object.prototype.hasOwnProperty.call(
            navShelfCache?.shelfBySubscription,
            sub.subscription_id,
          ),
        );
      const shouldSkipNetwork =
        cacheCoversSubscriptions && options?.skipNetworkWhenFresh === true;

      if (cacheStillFresh) {
        const cached: Record<number, ShelfItem[]> = {};
        for (const sub of shelfSubItems) {
          cached[sub.subscription_id] =
            navShelfCache?.shelfBySubscription[sub.subscription_id] || [];
        }
        setShelfBySubscription(cached);
      }

      if (shouldSkipNetwork) {
        setShelfLoading(false);
        return;
      }

      const requestVersion = ++shelfRequestVersionRef.current;
      setShelfLoading(true);
      try {
        const shelfEntries = await Promise.all(
          shelfSubItems.map(async (sub) => {
            try {
              const shelfResp = (await getSubscriptionShelf(
                sub.subscription_id,
                {
                  includeCover: false,
                },
              )) as {
                items?: ShelfItem[];
              };
              return [
                sub.subscription_id,
                Array.isArray(shelfResp?.items) ? shelfResp.items : [],
              ] as const;
            } catch {
              return [sub.subscription_id, []] as const;
            }
          }),
        );

        if (requestVersion !== shelfRequestVersionRef.current) {
          return;
        }

        const shelfMap = Object.fromEntries(shelfEntries) as Record<
          number,
          ShelfItem[]
        >;
        setShelfBySubscription(shelfMap);
        navShelfCache = {
          expiresAt: Date.now() + SHELF_CACHE_TTL_MS,
          shelfBySubscription: shelfMap,
        };

        const readingRemoteSubs = getNavShelfCoverHydrationTargets(shelfSubItems);
        if (readingRemoteSubs.length > 0) {
          void (async () => {
            if (requestVersion !== shelfRequestVersionRef.current) {
              return;
            }

            const coverEntries = await Promise.all(
              readingRemoteSubs.map(async (sub) => {
                try {
                  const shelfResp = (await getSubscriptionShelf(
                    sub.subscription_id,
                    {
                      includeCover: true,
                    },
                  )) as {
                    items?: ShelfItem[];
                  };
                  return [
                    sub.subscription_id,
                    Array.isArray(shelfResp?.items)
                      ? shelfResp.items
                      : ([] as ShelfItem[]),
                  ] as const;
                } catch {
                  return [sub.subscription_id, [] as ShelfItem[]] as const;
                }
              }),
            );

            if (requestVersion !== shelfRequestVersionRef.current) {
              return;
            }

            setShelfBySubscription((prev) => {
              let changed = false;
              const next: Record<number, ShelfItem[]> = { ...prev };

              for (const [subscriptionId, coveredItems] of coverEntries) {
                const currentItems = prev[subscriptionId] || [];
                const mergedItems = mergeShelfItemsWithCoverPayload(
                  currentItems,
                  coveredItems,
                );
                if (mergedItems !== currentItems) {
                  changed = true;
                  next[subscriptionId] = mergedItems;
                }
              }

              if (!changed) {
                return prev;
              }

              navShelfCache = {
                expiresAt: Date.now() + SHELF_CACHE_TTL_MS,
                shelfBySubscription: next,
              };
              return next;
            });
          })();
        }
      } finally {
        if (requestVersion === shelfRequestVersionRef.current) {
          setShelfLoading(false);
        }
      }
    },
    [],
  );

  const loadDashboard = useCallback(
    async (options?: { silent?: boolean }) => {
      const silent = options?.silent === true;
      if (!silent) {
        setLoading(true);
      }
      setError(null);
      setSourcesError(null);
      setSourceSummaryLoading(true);
      const requestVersion = ++dashboardRequestVersionRef.current;
      try {
        const bootstrap = loadDashboardHomeBootstrap<
          ContinueApiItem,
          SourceSummaryResponse,
          PracticeTodayResponse
        >({
          getContinueItems,
          getPracticeToday,
          getSourceSummary: getSourceSummary as () => Promise<SourceSummaryResponse>,
        });

        void bootstrap.sourceSummary
          .then((summary) => {
            if (
              !isCurrentDashboardRequest(
                requestVersion,
                dashboardRequestVersionRef.current,
              )
            ) {
              return;
            }

            setSourceSummary(summary);
            setSourceSummaryLoaded(true);
            setSourcesError(null);
          })
          .catch((e: unknown) => {
            if (
              !isCurrentDashboardRequest(
                requestVersion,
                dashboardRequestVersionRef.current,
              )
            ) {
              return;
            }

            setSourcesError(
              e instanceof Error ? e.message : "Failed to load source summary",
            );
          })
          .finally(() => {
            if (
              isCurrentDashboardRequest(
                requestVersion,
                dashboardRequestVersionRef.current,
              )
            ) {
              setSourceSummaryLoading(false);
            }
          });

        void bootstrap.practiceToday
          .then((practiceResp) => {
            if (
              !isCurrentDashboardRequest(
                requestVersion,
                dashboardRequestVersionRef.current,
              )
            ) {
              return;
            }
            setPracticeToday(practiceResp as PracticeTodayResponse);
          })
          .catch(() => {
            if (
              isCurrentDashboardRequest(
                requestVersion,
                dashboardRequestVersionRef.current,
              )
            ) {
              setPracticeToday(null);
            }
          });

        const { continueItems } = await bootstrap.critical;

        if (
          !isCurrentDashboardRequest(
            requestVersion,
            dashboardRequestVersionRef.current,
          )
        ) {
          return;
        }

        setContinueRecords(continueItems);
      } catch (e: unknown) {
        applyDashboardRequestError({
          requestVersion,
          currentVersion: dashboardRequestVersionRef.current,
          error: e,
          setError,
        });
      } finally {
        finishDashboardRequestLoading({
          requestVersion,
          currentVersion: dashboardRequestVersionRef.current,
          silent,
          setLoading,
        });
      }
    },
    [],
  );

  const loadSourceData = useCallback(
    async (options?: { force?: boolean; forceShelf?: boolean }) => {
      const force = options?.force === true;
      const forceShelf = options?.forceShelf === true;
      if (sourcesLoaded && !force && !forceShelf) {
        return;
      }

      setSourcesLoading(true);
      setSourcesError(null);
      const requestVersion = ++sourceRequestVersionRef.current;

      const isCurrentSourceRequest = () =>
        requestVersion === sourceRequestVersionRef.current;

      try {
        const [subscriptionResp, downloadResp] = await Promise.all([
          getSubscriptions(),
          getDownloads(),
        ]);

        if (!isCurrentSourceRequest()) return;

        const subItems = Array.isArray(subscriptionResp?.items)
          ? (subscriptionResp.items as SubscriptionItem[])
          : [];
        const downloadItems = Array.isArray(downloadResp?.items)
          ? (downloadResp.items as DownloadItem[])
          : [];

        setSubscriptions(subItems);
        setDownloads(downloadItems);
        setSourcesError(null);

        void preloadPodcastRoute().catch(() => undefined);

        const shelfPromise = loadShelfForSubscriptions(subItems, {
          skipNetworkWhenFresh: !forceShelf,
        });

        const epubCatalogPromise = getEpubCatalog()
          .then((catalogResp) => {
            if (!isCurrentSourceRequest()) return;
            const catalogItems = Array.isArray(catalogResp?.items)
              ? (catalogResp.items as EpubCatalogItem[])
              : [];
            setEpubCoverByItemId(buildEpubCoverMap(catalogItems));
            setEpubCatalogMetaByItemId(buildEpubCatalogMetaMap(catalogItems));
          })
          .catch(() => {
            if (isCurrentSourceRequest()) {
              setEpubCoverByItemId({});
              setEpubCatalogMetaByItemId({});
            }
          });

        const comicCatalogPromise = getComicCatalog()
          .then((catalogResp) => {
            if (!isCurrentSourceRequest()) return;
            setComicCatalog(
              Array.isArray(catalogResp?.items)
                ? (catalogResp.items as ComicCatalogItem[])
                : [],
            );
          })
          .catch(() => {
            if (isCurrentSourceRequest()) setComicCatalog([]);
          });

        const podcastFeedsPromise = getPodcastFeeds()
          .then((value) => {
            if (!isCurrentSourceRequest()) return;
            setPodcastFeeds(
              Array.isArray(value)
                ? (value as PodcastFeedItem[])
                : Array.isArray(value?.items)
                  ? (value.items as PodcastFeedItem[])
                  : [],
            );
          })
          .catch(() => {
            if (isCurrentSourceRequest()) setPodcastFeeds([]);
          });

        await Promise.all([
          shelfPromise,
          epubCatalogPromise,
          comicCatalogPromise,
          podcastFeedsPromise,
        ]);

        if (!isCurrentSourceRequest()) return;
        setSourcesLoaded(true);
      } catch (e: unknown) {
        if (!isCurrentSourceRequest()) return;
        setSourcesError(e instanceof Error ? e.message : "Failed to load sources");
      } finally {
        if (isCurrentSourceRequest()) {
          setSourcesLoading(false);
        }
      }
    },
    [loadShelfForSubscriptions, sourcesLoaded],
  );

  const warmPodcastRoute = useCallback(() => {
    void preloadPodcastRoute().catch(() => undefined);
  }, []);

  const openPodcastHub = useCallback(() => {
    setPodcastRouteOpening(true);
    warmPodcastRoute();
    navigate(PODCAST_SOURCE_ENTRY_PATH);
  }, [navigate, warmPodcastRoute]);

  useEffect(() => {
    warmPodcastRoute();
  }, [warmPodcastRoute]);

  useEffect(() => {
    epubDetailsRef.current = epubDetails;
  }, [epubDetails]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    if (view === "collection" || view === "source") {
      void loadSourceData();
    }
  }, [loadSourceData, view]);

  useEffect(() => {
    return subscribeContentProgressChanged((event) => {
      if (event.sourceType !== "podcast") return;
      void loadDashboard({ silent: true });
    });
  }, [loadDashboard]);

  useEffect(() => {
    const collectionParam = searchParams.get("collection");
    const sourceParam = searchParams.get("source");
    const validCollection = (
      Object.keys(COLLECTION_META) as CollectionId[]
    ).find((id) => id === collectionParam);

    if (!validCollection) {
      setView("home");
      setActiveCollectionId(null);
      setActiveSourceId(null);
      setActiveTab("home");
      refreshSourcePreviews();
      return;
    }

    setActiveCollectionId(validCollection);
    if (sourceParam) {
      setView("source");
      setActiveSourceId(sourceParam);
    } else {
      setView("collection");
      setActiveSourceId(null);
    }
  }, [refreshSourcePreviews, searchParams]);

  useEffect(() => {
    if (
      (view === "collection" || view === "source") &&
      activeCollectionId === "podcast"
    ) {
      navigate(PODCAST_SOURCE_ENTRY_PATH);
    }
  }, [activeCollectionId, navigate, view]);

  const ensureEpubDetail = useCallback(async (bookId: string) => {
    if (
      !reserveEpubDetailRequest(
        bookId,
        epubDetailsRef.current,
        reservedEpubDetailRequestsRef.current,
      )
    ) {
      return;
    }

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
      const data = (await getEpubUnitsWithStatus(bookId)) as {
        units?: UnitItem[];
      };

      const units = Array.isArray(data.units) ? data.units : [];
      const withActivity = [...units].sort((a, b) => {
        const aTs = getUnifiedArticleActivityTimestamp(a);
        const bTs = getUnifiedArticleActivityTimestamp(b);
        return bTs - aTs;
      });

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
    }
  }, []);

  const collectionSources = useMemo<Record<CollectionId, SourceCard[]>>(() => {
    return buildCollectionSources({
      comicCatalog,
      downloads,
      epubCatalogMetaByItemId,
      epubCoverByItemId,
      epubDetails,
      podcastFeeds,
      shelfBySubscription,
      subscriptions,
    });
  }, [
    comicCatalog,
    downloads,
    epubCatalogMetaByItemId,
    epubCoverByItemId,
    epubDetails,
    podcastFeeds,
    shelfBySubscription,
    subscriptions,
  ]);

  const sourceSummaryPreviewSources = useMemo<Record<CollectionId, SourceCard[]>>(
    () => buildSourceSummaryPreviewSources(sourceSummary),
    [sourceSummary],
  );

  const collectionCounts = useMemo<Record<CollectionId, number>>(() => {
    const counts = {} as Record<CollectionId, number>;
    for (const id of Object.keys(COLLECTION_META) as CollectionId[]) {
      counts[id] = sourcesLoaded
        ? collectionSources[id]?.length || 0
        : sourceSummary?.collections?.[id]?.count || 0;
    }
    return counts;
  }, [collectionSources, sourceSummary, sourcesLoaded]);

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
      const previewSources = sourcesLoaded
        ? collectionSources
        : sourceSummaryPreviewSources;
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
    [
      collectionSources,
      sourcePreviewRefreshKey,
      sourceSummaryPreviewSources,
      sourcesLoaded,
    ],
  );

  const activeCollection =
    activeCollectionId === null
      ? null
      : collections.find(
          (collection) => collection.id === activeCollectionId,
        ) || null;

  const renderMiniCover = (source: SourceCard, index: number) => (
    <div
      key={source.id}
      className={`relative aspect-[2/3] w-14 rounded-xl border-2 border-bg-surface bg-gradient-to-br ${source.coverTone} shadow-sm`}
      style={{ zIndex: 3 - index }}
    >
      {source.coverImage ? (
        <CoverArtwork
          src={source.coverImage}
          className="absolute inset-0 h-full w-full rounded-[10px] object-cover"
        />
      ) : source.sourceType === "audiobook" ? (
        <>
          <div className="absolute inset-0 rounded-[10px] bg-[linear-gradient(150deg,rgb(var(--color-semantic-warning-rgb)/0.28)_0%,rgb(var(--color-bg-surface-rgb)/0.94)_48%,rgb(var(--color-accent-primary-rgb)/0.2)_100%)]" />
          <div className="absolute inset-0 rounded-[10px] bg-[radial-gradient(circle_at_24%_16%,rgb(var(--color-bg-surface-rgb)/0.35),transparent_47%),linear-gradient(180deg,rgb(var(--color-semantic-warning-rgb)/0.14)_0%,rgb(var(--color-bg-surface-rgb)/0.01)_48%,rgb(var(--color-accent-primary-rgb)/0.11)_100%)]" />
          <div className="absolute inset-x-[11%] top-[15%] bottom-[16%] flex flex-col items-center justify-center overflow-hidden text-center">
            <div className="w-full max-w-full">
              <p className="line-clamp-3 break-words [overflow-wrap:anywhere] font-serif text-[7px] font-semibold leading-tight text-text-primary">
                {safeTitle(source.title)}
              </p>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="absolute inset-0 rounded-[10px] bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-bg-surface-rgb)/0.55),transparent_50%),radial-gradient(circle_at_82%_82%,rgb(var(--color-bg-surface-rgb)/0.35),transparent_45%)]" />
          <div className="absolute inset-x-1.5 top-1.5 rounded border border-border-default/50 bg-bg-surface/75 px-1 py-1">
            <p className="line-clamp-2 text-[7px] font-bold leading-tight text-text-primary">
              {safeTitle(source.title)}
            </p>
          </div>
        </>
      )}
      <span className="absolute inset-0 flex items-end justify-start p-2 text-xs font-bold text-text-inverse/90">
        {source.coverGlyph}
      </span>
    </div>
  );

  const activeSource =
    activeCollectionId && activeSourceId
      ? (() => {
          const sourceList = collectionSources[activeCollectionId];
          const exact = sourceList.find((source) => source.id === activeSourceId);
          if (exact) return exact;

          const sourceIdParts = activeSourceId.split(":");
          const rawSourceType = sourceIdParts[0];
          const itemIdParts = sourceIdParts.slice(2);
          const fallbackItemId =
            rawSourceType === "comic"
              ? activeSourceId.slice("comic:".length)
              : itemIdParts.join(":");
          if (!fallbackItemId) return null;

          return (
            sourceList.find(
              (source) =>
                source.sourceType === rawSourceType &&
                source.itemId === fallbackItemId,
            ) || null
          );
        })()
      : null;
  const activeEpubSourceItemId =
    view === "source" && activeSource?.sourceType === "epub"
      ? activeSource.itemId
      : null;

  useEffect(() => {
    if (activeEpubSourceItemId) {
      void ensureEpubDetail(activeEpubSourceItemId);
    }
  }, [activeEpubSourceItemId, ensureEpubDetail]);

  const continueItems = useMemo<ContinueItem[]>(() => {
    return buildContinueItems(continueRecords);
  }, [continueRecords]);
  const activeCollectionSources = activeCollectionId
    ? collectionSources[activeCollectionId]
    : [];
  const priorityContinueCoverIndex = continueItems.findIndex((item) =>
    Boolean(item.coverImage),
  );
  const priorityCollectionCoverIndex = activeCollectionSources.findIndex(
    (source) => Boolean(source.coverImage),
  );

  const hasSourceData = sourceSummaryLoaded || Boolean(sourceSummary) || sourcesLoaded;
  const homeSourcesInitialLoading = sourceSummaryLoading && !hasSourceData;
  const collectionSourcesInitialLoading =
    (sourcesLoading || shelfLoading) && !sourcesLoaded;
  const sourceViewLoading =
    view === "source" &&
    Boolean(activeSourceId) &&
    !activeSource &&
    !sourcesError &&
    (sourcesLoading || shelfLoading || !sourcesLoaded);
  const isHomeFullyEmpty =
    hasSourceData &&
    !shelfLoading &&
    isNavFullyEmpty({
      continueItemsCount: continueItems.length,
      collectionCounts,
      hasDefaultVisibleCollection: true,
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
    if (loading || error || view !== "home" || !shouldShowDiscoverRail) {
      setEmptyRailHeight(null);
      return;
    }

    const updateHeight = () => {
      const host = emptyRailHostRef.current;
      if (!host) return;
      const top = host.getBoundingClientRect().top;
      const viewportHeight = window.innerHeight;
      const bottomUiReserve = window.innerWidth < 1024 ? 88 : 20;
      const headingReserve = 86;
      const available = viewportHeight - top - bottomUiReserve - headingReserve;
      setEmptyRailHeight(Math.max(180, Math.floor(available)));
    };

    const frame = window.requestAnimationFrame(updateHeight);
    window.addEventListener("resize", updateHeight);
    window.addEventListener("orientationchange", updateHeight);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", updateHeight);
      window.removeEventListener("orientationchange", updateHeight);
    };
  }, [error, loading, shouldShowDiscoverRail, view]);

  useEffect(() => {
    if (loading || error || view !== "home" || !shouldShowDiscoverRail) {
      setDiscoverSources([]);
      setTrendingPodcasts([]);
      setDiscoverError(null);
      setDiscoverLoading(false);
      return;
    }

    let cancelled = false;
    setDiscoverLoading(true);
    setDiscoverError(null);

    void (async () => {
      const [discoverResult, podcastResult] = await Promise.allSettled([
        getDiscoverSources(),
        podcastApi.getTrendingPodcasts({ limit: 40 }),
      ]);

      if (cancelled) return;

      const errors: string[] = [];

      if (discoverResult.status === "fulfilled") {
        const items = Array.isArray(discoverResult.value?.items)
          ? discoverResult.value.items
          : [];
        setDiscoverSources(items);
      } else {
        setDiscoverSources([]);
        errors.push("Discover sources unavailable");
      }

      if (podcastResult.status === "fulfilled") {
        const items = Array.isArray(podcastResult.value)
          ? (podcastResult.value as PodcastTrendingRaw[])
          : Array.isArray(podcastResult.value?.items)
            ? (podcastResult.value.items as PodcastTrendingRaw[])
            : [];
        const normalized = items.map((item) => ({
          ...item,
          title: safeTitle(item.title, "Podcast"),
        }));
        setTrendingPodcasts(normalized);
      } else {
        setTrendingPodcasts([]);
        errors.push("Podcast trending unavailable");
      }

      setDiscoverError(errors.length > 0 ? errors.join(" · ") : null);
      setDiscoverLoading(false);
    })();

    return () => {
      cancelled = true;
    };
  }, [error, loading, shouldShowDiscoverRail, view]);

  const readingDiscoverSources = useMemo(
    () =>
      discoverSources
        .filter((item) => item.source_type === "reading")
        .slice(0, 16),
    [discoverSources],
  );

  const audiobookDiscoverSources = useMemo(
    () =>
      discoverSources
        .filter((item) => item.source_type === "audiobook")
        .slice(0, 16),
    [discoverSources],
  );

  const trendingPodcastSources = useMemo(
    () => trendingPodcasts.slice(0, 24),
    [trendingPodcasts],
  );

  const scrollToTop = useCallback(() => {
    contentScrollRef.current?.scrollTo({ top: 0, left: 0, behavior: "smooth" });
    window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
  }, []);

  const openCollection = (collectionId: CollectionId) => {
    if (collectionId === "podcast") {
      openPodcastHub();
      return;
    }
    void loadSourceData();
    setSearchParams({ collection: collectionId });
    scrollToTop();
  };

  const handleNoHistoryPrimaryStart = useCallback(
    (sourceType: "reading" | "podcast" | "audiobook") => {
      if (sourceType === "podcast") {
        openPodcastHub();
        return;
      }
      navigate(getNoHistoryPrimaryPath(sourceType));
    },
    [navigate, openPodcastHub],
  );

  const handleNoHistoryOpenDiscover = useCallback(() => {
    setShowNoHistoryDiscoverRail(true);
    scrollToTop();
  }, [scrollToTop]);

  const handleNoHistoryCloseDiscover = useCallback(() => {
    setShowNoHistoryDiscoverRail(false);
    scrollToTop();
  }, [scrollToTop]);

  const openSource = (source: SourceCard) => {
    if (source.isProblem) {
      return;
    }
    if (source.sourceType === "podcast") {
      openPodcastHub();
      return;
    }
    if (source.sourceType === "comic") {
      navigate(`/comic/${encodeURIComponent(source.itemId)}`);
      return;
    }
    setSearchParams({ collection: source.collectionId, source: source.id });
    if (source.sourceType === "epub") {
      void ensureEpubDetail(source.itemId);
    }
    scrollToTop();
  };

  const goHome = () => {
    refreshSourcePreviews();
    setSearchParams({});
    scrollToTop();
  };

  const goBack = () => {
    if (view === "source") {
      if (activeCollectionId) {
        setSearchParams({ collection: activeCollectionId });
      } else {
        setSearchParams({});
      }
      return;
    }
    goHome();
  };

  const handleTabClick = (
    tabId: (typeof APP_TOP_NAV_TABS)[number]["id"],
    path: string | null,
  ) => {
    setActiveTab(tabId);
    if (!path) {
      goHome();
      return;
    }
    navigate(path);
  };

  const handleMarqueeSubscribe = useCallback(
    async (payload: MarqueeSubscribePayload) => {
      if (payload.kind === "discover") {
        await sourcesApi.createSubscription(payload.sourceId);
      } else {
        await podcastApi.subscribeToPodcast(payload.rssUrl);
      }
    },
    [],
  );

  const sourceModes = useMemo<LearningMode[]>(() => {
    return buildSourceModes({ activeSource, epubDetails });
  }, [activeSource, epubDetails]);

  const isPodcastCollectionView =
    view === "collection" && activeCollectionId === "podcast";

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-bg-base font-sans text-text-primary flex flex-col">
      <AppTopNav
        activeTab={activeTab}
        onHomeClick={goHome}
        onTabClick={handleTabClick}
      />

      {podcastRouteOpening ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-[70] flex items-center justify-center bg-bg-base/70 px-6 backdrop-blur-sm"
        >
          <div className="flex items-center gap-3 rounded-2xl border border-border bg-bg-surface/95 px-5 py-4 shadow-2xl">
            <Loader2 className="h-5 w-5 animate-spin text-accent-primary" />
            <div>
              <p className="text-sm font-bold text-text-primary">
                Opening Podcast Sources
              </p>
              <p className="text-xs text-text-muted">
                Preparing the podcast workspace...
              </p>
            </div>
          </div>
        </div>
      ) : null}

      <div
        ref={contentScrollRef}
        className={`relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain lg:pb-0 ${
          view === "home" && shouldShowDiscoverRail ? "pb-0" : "pb-24"
        }`}
      >
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 h-[600px] w-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 h-[800px] w-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className={`fixed inset-0 pointer-events-none ${
            view === "home" && shouldShowDiscoverRail
              ? "opacity-[0.008]"
              : "opacity-[0.02]"
          }`}
          style={{
            backgroundImage:
              "linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)",
            backgroundSize: "80px 80px",
          }}
        />

        {loading ? (
          <NavDashboardLoadingSkeleton />
        ) : error ? (
          <main className="relative z-10 mx-auto w-full max-w-6xl px-5 py-12 lg:px-10">
            <div
              className={`${elevatedCardClass} rounded-[2rem] p-6 text-center`}
            >
              <p className="text-lg font-semibold text-text-primary">
                Dashboard load failed
              </p>
              <p className="mt-2 text-sm text-text-muted">{error}</p>
              <button
                type="button"
                onClick={() => void loadDashboard()}
                className="mt-4 rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse"
              >
                Retry
              </button>
            </div>
          </main>
        ) : null}

        {!loading && !error && view === "home" && (
          <main
            className={`relative z-10 mx-auto w-full max-w-6xl px-5 pt-8 lg:px-10 ${
              shouldShowDiscoverRail
                ? "pb-2"
                : isNoHistoryHomeState
                  ? "pb-12 lg:min-h-[calc(100dvh-9rem-var(--lumoralingo-titlebar-height,0px))]"
                  : "pb-12"
            }`}
          >
            {shouldShowDiscoverRail ? (
              <section ref={emptyRailHostRef} className="pb-1">
                {isNoHistoryDiscoverRailActive ? (
                  <div className="mx-auto mb-3 w-full max-w-6xl px-3 sm:px-0">
                    <button
                      type="button"
                      onClick={handleNoHistoryCloseDiscover}
                      className="inline-flex items-center gap-1.5 rounded-full border border-border-default bg-bg-elevated px-3 py-1.5 text-xs font-semibold text-text-secondary transition hover:border-accent-primary/40 hover:text-text-primary"
                    >
                      <ChevronLeft className="h-3.5 w-3.5" />
                      Back to quick start
                    </button>
                  </div>
                ) : null}
                <div className="relative left-1/2 right-1/2 w-screen -ml-[50vw] -mr-[50vw] px-1 sm:px-3 lg:px-6">
                  <MarqueeDiscoverRail
                    readingSources={readingDiscoverSources}
                    audiobookSources={audiobookDiscoverSources}
                    podcastSources={trendingPodcastSources}
                    subscribedDiscoverSourceIds={subscribedDiscoverSourceIds}
                    loading={discoverLoading}
                    errorMessage={discoverError}
                    maxHeightPx={emptyRailHeight ?? undefined}
                    onSubscribe={handleMarqueeSubscribe}
                  />
                </div>
              </section>
            ) : (
              <>
                <section className="mb-7 sm:mb-10">
                  <div className="mb-4 flex items-center justify-between gap-4 sm:mb-5">
                    <div>
                      <p className="mb-1 inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-elevated px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
                        Continue Learning
                      </p>
                      <h1 className="text-2xl font-bold tracking-tight text-text-primary sm:text-3xl lg:text-4xl">
                        Pick up where you left off.
                      </h1>
                    </div>
                  </div>

                  {continueItems.length > 0 ? (
                    <div className="-mx-1 flex items-stretch gap-3 overflow-x-auto px-1 pb-1 no-scrollbar sm:gap-4 sm:pb-2">
                      {continueItems.map((item, index) => (
                        <div
                          key={item.id}
                          className="group flex min-w-[132px] max-w-[132px] flex-col sm:min-w-[170px] sm:max-w-[170px]"
                        >
                          <button
                            type="button"
                            onClick={() => navigate(item.path)}
                            className="flex w-full flex-1 flex-col text-left"
                          >
                            <CoverCard
                              item={item}
                              forceAspectClass="aspect-[2/3]"
                              imagePriority={
                                index === priorityContinueCoverIndex
                                  ? "high"
                                  : undefined
                              }
                            />
                            <div className="mt-2 min-h-[38px] sm:mt-3 sm:min-h-[44px]">
                              <p className="truncate text-xs font-bold text-text-primary sm:text-sm">
                                {item.title}
                              </p>
                              <p className="truncate text-[11px] text-text-muted sm:text-xs">
                                {item.subtitle}
                              </p>
                            </div>
                          </button>
                          <div className="mt-2 h-7">
                            {item.sourceCollectionId && item.sourceId ? (
                              <button
                                type="button"
                                onClick={() => {
                                  const sourceCardId = item.sourceId;
                                  if (!sourceCardId) return;
                                  const sourceList =
                                    collectionSources[
                                      item.sourceCollectionId || "reading"
                                    ];
                                  let source = sourceList.find(
                                    (candidate) =>
                                      candidate.id === sourceCardId,
                                  );
                                  if (
                                    !source &&
                                    sourceCardId.startsWith("epub:")
                                  ) {
                                    const legacyItemId = sourceCardId.slice(
                                      "epub:".length,
                                    );
                                    source = sourceList.find(
                                      (candidate) =>
                                        candidate.sourceType === "epub" &&
                                        candidate.itemId === legacyItemId,
                                    );
                                  }
                                  if (
                                    !source &&
                                    sourceCardId.startsWith("audiobook:")
                                  ) {
                                    const legacyItemId = sourceCardId.slice(
                                      "audiobook:".length,
                                    );
                                    source = sourceList.find(
                                      (candidate) =>
                                        candidate.sourceType === "audiobook" &&
                                        candidate.itemId === legacyItemId,
                                    );
                                  }
                                  if (
                                    !source &&
                                    sourceCardId.startsWith("comic:")
                                  ) {
                                    const legacyItemId = sourceCardId.slice(
                                      "comic:".length,
                                    );
                                    source = sourceList.find(
                                      (candidate) =>
                                        candidate.sourceType === "comic" &&
                                        candidate.itemId === legacyItemId,
                                    );
                                  }
                                  if (source) {
                                    openSource(source);
                                    return;
                                  }
                                  void loadSourceData();
                                  setSearchParams({
                                    collection:
                                      item.sourceCollectionId || "reading",
                                    source: sourceCardId,
                                  });
                                }}
                                className="inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-elevated px-2 py-0.5 text-[10px] font-semibold text-text-secondary sm:px-2.5 sm:py-1 sm:text-[11px]"
                              >
                                Source
                                <ChevronRight className="h-3 w-3" />
                              </button>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <NavNoHistoryTaskHero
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
                  )}
                </section>

                <section className="mb-7 sm:mb-10">
                  <div className={`${elevatedCardClass} rounded-[2rem] p-5`}>
                    <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
                      <div className="min-w-0">
                        <p className="text-xs uppercase tracking-[0.28em] text-text-muted">
                          Today Practice
                        </p>
                        <h2 className="mt-2 text-xl font-semibold text-text-primary">
                          One sentence is enough
                        </h2>
                        <p className="mt-2 max-w-2xl text-sm leading-6 text-text-secondary">
                          Write one sentence. Get one useful fix. Keep going if
                          you want.
                        </p>
                        <p className="mt-3 text-xs font-semibold uppercase tracking-[0.2em] text-text-muted">
                          {practiceToday?.active_session
                            ? "In progress"
                            : practiceToday?.day.session_count
                              ? `${practiceToday.day.session_count} session today`
                              : "Not started"}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-2 md:justify-end">
                        <button
                          type="button"
                          onClick={() => navigate("/practice")}
                          className="rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
                        >
                          {practiceToday?.active_session
                            ? "Continue today's sentence"
                            : practiceToday?.day.session_count
                              ? "View today's practice"
                              : "Start today's sentence"}
                        </button>
                        <button
                          type="button"
                          onClick={() => navigate("/practice?tab=history")}
                          className="rounded-full border border-border bg-bg-elevated px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-accent-primary/40 hover:text-text-primary"
                        >
                          Past practice
                        </button>
                      </div>
                    </div>
                  </div>
                </section>

                <section>
                  <div className="mb-4 flex items-center justify-between sm:mb-5">
                    <h2 className="text-lg font-bold tracking-tight text-text-primary sm:text-xl">
                      Explore Collections
                    </h2>
                    <span className="rounded-full border border-border-default bg-bg-elevated px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted sm:px-3 sm:text-xs">
                      {collections.length} Collections
                    </span>
                  </div>

                  {homeSourcesInitialLoading ? (
                    <NavSourcesLoadingSkeleton />
                  ) : sourcesError && !hasSourceData ? (
                    <div className="rounded-2xl border border-border-default bg-bg-surface/95 p-5 shadow-xl backdrop-blur-xl">
                      <p className="text-sm font-semibold text-text-primary">
                        Sources unavailable
                      </p>
                      <p className="mt-1 text-sm text-text-muted">
                        {sourcesError}
                      </p>
                      <button
                        type="button"
                        onClick={() =>
                          void loadDashboard({ silent: true })
                        }
                        className="mt-4 rounded-full bg-accent-primary px-4 py-2 text-xs font-semibold text-text-inverse"
                      >
                        Retry Sources
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                      {collections.map((collection) => (
                        <button
                          key={collection.id}
                          type="button"
                          onClick={() => openCollection(collection.id)}
                          onFocus={
                            collection.id === "podcast"
                              ? warmPodcastRoute
                              : undefined
                          }
                          onPointerEnter={
                            collection.id === "podcast"
                              ? warmPodcastRoute
                              : undefined
                          }
                          onTouchStart={
                            collection.id === "podcast"
                              ? warmPodcastRoute
                              : undefined
                          }
                          className="group flex items-center justify-between gap-3 rounded-2xl border border-border bg-bg-surface/95 p-4 text-left shadow-xl backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5 hover:border-accent-primary/30 sm:gap-5 sm:rounded-[2rem] sm:p-6"
                        >
                          <div className="min-w-0 flex-1">
                            <h3 className="mb-1 text-base font-bold text-text-primary sm:text-lg">
                              {collection.title}
                            </h3>
                            <p className="line-clamp-1 text-xs text-text-muted sm:line-clamp-2 sm:text-sm">
                              {collection.description}
                            </p>
                            <div className="mt-2 inline-flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-text-muted sm:mt-3 sm:text-xs">
                              <span>{collection.count} sources</span>
                              <ChevronRight className="h-3.5 w-3.5 transition group-hover:translate-x-0.5" />
                            </div>
                          </div>

                          <div className="flex w-[84px] shrink-0 -space-x-5 justify-end sm:w-[108px] sm:-space-x-7">
                            {homePreviewSources[collection.id].map(
                              (source, index) =>
                                renderMiniCover(source, index),
                            )}
                          </div>
                        </button>
                      ))}
                    </div>
                  )}
                </section>
              </>
            )}
          </main>
        )}

        {!loading &&
          !error &&
          view === "collection" &&
          activeCollectionId &&
          activeCollection && (
            <main className="relative z-10 mx-auto w-full max-w-6xl px-5 pb-12 pt-8 lg:px-10">
              <button
                type="button"
                onClick={goBack}
                className={`${backButtonClass} mb-6`}
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Back to Collections</span>
              </button>

              <div className="mb-8">
                <h1 className="mb-2 text-3xl font-bold tracking-tight text-text-primary lg:text-5xl">
                  {activeCollection.title}
                </h1>
                <p className="max-w-2xl text-text-muted">
                  {activeCollection.description}
                </p>
              </div>

              {isPodcastCollectionView ? (
                <div className="grid grid-cols-1 gap-4 sm:max-w-sm">
                  <button
                    type="button"
                    onClick={openPodcastHub}
                    onFocus={warmPodcastRoute}
                    onPointerEnter={warmPodcastRoute}
                    onTouchStart={warmPodcastRoute}
                    className="group text-left"
                  >
                    <CoverCard
                      item={{
                        id: "podcast:hub",
                        sourceType: "podcast",
                        itemId: "hub",
                        collectionId: "podcast",
                        title: "Podcast Hub",
                        subtitle: "Library / Discover / Downloads",
                        summary:
                          "Enter the full podcast workspace with all features.",
                        stat: `${collectionSources.podcast.length} subscribed channels`,
                        coverGlyph: "PH",
                        coverTone: withTone(0),
                      }}
                      forceAspectClass="aspect-square"
                    />
                    <div className="mt-3 min-h-[44px]">
                      <p className="truncate text-sm font-bold text-text-primary">
                        Podcast Hub
                      </p>
                      <p className="truncate text-xs text-text-muted">
                        Open all podcast features
                      </p>
                    </div>
                  </button>
                </div>
              ) : collectionSourcesInitialLoading ? (
                <NavSourcesLoadingSkeleton />
              ) : sourcesError && !sourcesLoaded ? (
                <div className="rounded-2xl border border-border-default bg-bg-surface/95 p-5 shadow-xl backdrop-blur-xl sm:max-w-md">
                  <p className="text-sm font-semibold text-text-primary">
                    Sources unavailable
                  </p>
                  <p className="mt-1 text-sm text-text-muted">{sourcesError}</p>
                  <button
                    type="button"
                    onClick={() =>
                      void loadSourceData({ force: true, forceShelf: true })
                    }
                    className="mt-4 rounded-full bg-accent-primary px-4 py-2 text-xs font-semibold text-text-inverse"
                  >
                    Retry Sources
                  </button>
                </div>
              ) : activeCollectionId === "visual-reading" &&
                collectionSources["visual-reading"].length === 0 ? (
                <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
                  <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl bg-accent-primary/10 text-accent-primary">
                    <Images className="h-6 w-6" />
                  </div>
                  <p className="text-base font-bold text-text-primary">
                    Add local ZIP or CBZ comics to start visual reading.
                  </p>
                  <p className="mt-2 text-sm leading-relaxed text-text-muted">
                    LumoraLingo currently supports local ZIP/CBZ comic archives and will save your page progress across sessions.
                  </p>
                  <p className="mt-4 text-xs font-semibold uppercase tracking-wider text-text-muted">
                    Supported formats: .cbz, .zip
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                  {activeCollectionSources.map((source, index) => {
                    const cardBody = (
                      <>
                        <CoverCard
                          item={source}
                          imagePriority={
                            index === priorityCollectionCoverIndex
                              ? "high"
                              : undefined
                          }
                        />
                        <div className="mt-3 min-h-[60px] [@media(max-width:360px)]:min-h-[72px] sm:min-h-[44px]">
                          <p className="line-clamp-2 text-xs font-bold leading-snug text-text-primary [@media(max-width:360px)]:line-clamp-3 [@media(max-width:360px)]:text-[11px] sm:text-sm sm:line-clamp-1">
                            {source.title}
                          </p>
                          <p className="line-clamp-1 text-[11px] text-text-muted [@media(max-width:360px)]:hidden sm:text-xs">
                            {source.subtitle}
                          </p>
                          {source.isProblem ? (
                            <p className="mt-1 line-clamp-2 text-[11px] text-semantic-warning">
                              {source.problemDetail ||
                                "LumoraLingo found this archive but cannot read it."}
                            </p>
                          ) : null}
                        </div>
                      </>
                    );

                    return source.isProblem ? (
                      <div key={source.id} className="group text-left opacity-90">
                        {cardBody}
                      </div>
                    ) : (
                      <button
                        key={source.id}
                        type="button"
                        onClick={() => openSource(source)}
                        className="group text-left"
                      >
                        {cardBody}
                      </button>
                    );
                  })}
                </div>
              )}
            </main>
          )}

        {!loading &&
          !error &&
          view === "source" &&
          !activeSource &&
          activeCollectionId && (
            <main className="relative z-10 mx-auto w-full max-w-5xl px-5 pb-20 pt-8 lg:px-10">
              <button
                type="button"
                onClick={goBack}
                className={`${backButtonClass} mb-6`}
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Back to Sources</span>
              </button>

              {sourceViewLoading ? (
                <NavSourcesLoadingSkeleton />
              ) : sourcesError && !sourcesLoaded ? (
                <div className="rounded-2xl border border-border-default bg-bg-surface/95 p-5 shadow-xl backdrop-blur-xl sm:max-w-md">
                  <p className="text-sm font-semibold text-text-primary">
                    Sources unavailable
                  </p>
                  <p className="mt-1 text-sm text-text-muted">{sourcesError}</p>
                  <button
                    type="button"
                    onClick={() =>
                      void loadSourceData({ force: true, forceShelf: true })
                    }
                    className="mt-4 rounded-full bg-accent-primary px-4 py-2 text-xs font-semibold text-text-inverse"
                  >
                    Retry Sources
                  </button>
                </div>
              ) : (
                <div className={`${elevatedCardClass} max-w-xl rounded-[2rem] p-6`}>
                  <p className="text-base font-bold text-text-primary">
                    Source not found
                  </p>
                  <p className="mt-2 text-sm leading-relaxed text-text-muted">
                    This source may have been removed or is not available in the current collection.
                  </p>
                </div>
              )}
            </main>
          )}

        {!loading &&
          !error &&
          view === "source" &&
          activeSource &&
          activeCollectionId && (
            <main className="relative z-10 mx-auto w-full max-w-5xl px-5 pb-20 pt-8 lg:px-10">
              <button
                type="button"
                onClick={goBack}
                className={`${backButtonClass} mb-6`}
              >
                <ChevronLeft className="h-4 w-4" />
                <span>Back to Sources</span>
              </button>

              <div className="grid grid-cols-1 gap-6 lg:grid-cols-[176px_minmax(0,1fr)] lg:gap-8">
                <div className="mx-auto w-full max-w-[128px] lg:mx-0 lg:max-w-none">
                  <CoverCard
                    item={activeSource}
                    imagePriority={activeSource.coverImage ? "high" : undefined}
                  />
                </div>
                <div>
                  <p className="mb-3 inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-base px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
                    {COLLECTION_META[activeCollectionId].title}
                  </p>
                  <h1 className="mb-2 text-2xl font-bold tracking-tight text-text-primary sm:text-3xl lg:text-5xl">
                    {activeSource.title}
                  </h1>
                  <p className="mb-4 text-sm text-text-muted sm:mb-5 sm:text-lg">
                    {activeSource.subtitle}
                  </p>
                  <p className="mb-6 max-w-2xl text-sm leading-relaxed text-text-secondary line-clamp-2 sm:mb-8 sm:text-base sm:line-clamp-none">
                    {activeSource.summary}
                  </p>

                  <div className="mb-3 flex items-center justify-between sm:mb-4">
                    <h2 className="text-lg font-bold text-text-primary">
                      Study Modes
                    </h2>
                    <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                      Select to start
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {sourceModes.map((mode) => {
                      const ModeIcon = mode.icon;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => navigate(mode.path)}
                          className="group rounded-2xl border border-border bg-bg-surface/95 p-4 text-left shadow-xl backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5 hover:border-accent-primary/30"
                        >
                          <div className="mb-3 flex h-10 w-10 items-center justify-center rounded-full bg-bg-base text-text-primary transition group-hover:bg-accent-primary group-hover:text-text-inverse">
                            <ModeIcon className="h-5 w-5" />
                          </div>
                          <p className="mb-1 font-bold text-text-primary">
                            {mode.title}
                          </p>
                          <p className="text-sm text-text-muted">
                            {mode.description}
                          </p>
                        </button>
                      );
                    })}
                  </div>

                  {activeSource.sourceType === "epub" &&
                  epubDetails[activeSource.itemId]?.loading ? (
                    <div className="mt-4 inline-flex items-center gap-2 text-xs font-semibold text-text-muted">
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      Loading chapter status...
                    </div>
                  ) : null}
                </div>
              </div>
            </main>
          )}
      </div>
    </div>
  );
}
