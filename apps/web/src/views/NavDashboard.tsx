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
  getDiscoverSources,
  getPracticeToday,
  getSourceSummary,
} from "../api/navDashboard";
import * as podcastApi from "../api/podcast";
import AppTopNav from "../components/layout/AppTopNav";
import { APP_TOP_NAV_TABS } from "../components/layout/appTopNavConfig";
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
import { preloadPodcastRoute } from "./navDashboard/podcastRoutePreload";
import { AudiobookCollectionPanel } from "./navDashboard/AudiobookCollectionPanel";
import { PodcastCollectionPanel } from "./navDashboard/PodcastCollectionPanel";
import { ReadingCollectionPanel } from "./navDashboard/ReadingCollectionPanel";
import { VisualReadingCollectionPanel } from "./navDashboard/VisualReadingCollectionPanel";
import {
  CoverCard,
  CoverArtwork,
  elevatedCardClass,
} from "./navDashboard/coverCard";
import {
  NavCollectionsLoadingSkeleton,
  NavDashboardLoadingSkeleton,
} from "./navDashboard/NavDashboardSkeleton";
import { buildContinueItems } from "./navDashboard/continueItems";
import {
  buildSourceSummaryPreviewSources,
  safeTitle,
} from "./navDashboard/sourceCards";
import type {
  CollectionId,
  ContinueApiItem,
  ContinueItem,
  PodcastTrendingRaw,
  SourceCard,
  SourceSummaryResponse,
} from "./navDashboard/types";
import type { PracticeTodayResponse } from "./practice/types";

const PODCAST_SOURCE_ENTRY_PATH = "/podcast?from=nav&collection=podcast";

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

const getValidCollectionId = (value: string | null): CollectionId | null =>
  (Object.keys(COLLECTION_META) as CollectionId[]).find((id) => id === value) ||
  null;

export default function NavDashboard() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const activeCollectionId = getValidCollectionId(searchParams.get("collection"));
  const activeSourceId = activeCollectionId ? searchParams.get("source") : null;
  const view = activeCollectionId
    ? activeSourceId
      ? "source"
      : "collection"
    : "home";

  const [activeTab, setActiveTab] =
    useState<(typeof APP_TOP_NAV_TABS)[number]["id"]>("home");
  const [podcastRouteOpening, setPodcastRouteOpening] = useState(false);

  const [loading, setLoading] = useState(true);
  const [sourceSummaryLoading, setSourceSummaryLoading] = useState(true);
  const [sourceSummaryLoaded, setSourceSummaryLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sourcesError, setSourcesError] = useState<string | null>(null);

  const [sourceSummary, setSourceSummary] =
    useState<SourceSummaryResponse | null>(null);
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

  const refreshSourcePreviews = useCallback(() => {
    setSourcePreviewRefreshKey((value) => value + 1);
  }, []);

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
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    return subscribeContentProgressChanged((event) => {
      if (event.sourceType !== "podcast") return;
      void loadDashboard({ silent: true });
    });
  }, [loadDashboard]);

  useEffect(() => {
    if (view === "home") {
      setActiveTab("home");
      refreshSourcePreviews();
    }
  }, [refreshSourcePreviews, view]);

  const sourceSummaryPreviewSources = useMemo<Record<CollectionId, SourceCard[]>>(
    () => buildSourceSummaryPreviewSources(sourceSummary),
    [sourceSummary],
  );

  const collectionCounts = useMemo<Record<CollectionId, number>>(() => {
    const counts = {} as Record<CollectionId, number>;
    for (const id of Object.keys(COLLECTION_META) as CollectionId[]) {
      counts[id] = sourceSummary?.collections?.[id]?.count || 0;
    }
    return counts;
  }, [sourceSummary]);

  const subscribedDiscoverSourceIds = useMemo(
    () =>
      new Set(
        discoverSources
          .filter(
            (item) =>
              (item as SourceDiscoverItem & { is_subscribed?: boolean })
                .is_subscribed === true,
          )
          .map((item) => item.source_id)
          .filter(
            (id): id is string =>
              typeof id === "string" && id.trim().length > 0,
          ),
      ),
    [discoverSources],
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
          <div className="absolute inset-0 rounded-[10px] bg-[linear-gradient(150deg,rgb(var(--color-status-warning-fg-rgb)/0.28)_0%,rgb(var(--color-surface-card-rgb)/0.94)_48%,rgb(var(--color-action-primary-bg-rgb)/0.2)_100%)]" />
          <div className="absolute inset-0 rounded-[10px] bg-[radial-gradient(circle_at_24%_16%,rgb(var(--color-surface-card-rgb)/0.35),transparent_47%),linear-gradient(180deg,rgb(var(--color-status-warning-fg-rgb)/0.14)_0%,rgb(var(--color-surface-card-rgb)/0.01)_48%,rgb(var(--color-action-primary-bg-rgb)/0.11)_100%)]" />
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
          <div className="absolute inset-0 rounded-[10px] bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-surface-card-rgb)/0.55),transparent_50%),radial-gradient(circle_at_82%_82%,rgb(var(--color-surface-card-rgb)/0.35),transparent_45%)]" />
          <div className="absolute inset-x-1.5 top-1.5 rounded border border-border-default/50 bg-surface-card/75 px-1 py-1">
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

  const continueItems = useMemo<ContinueItem[]>(() => {
    return buildContinueItems(continueRecords);
  }, [continueRecords]);
  const priorityContinueCoverIndex = continueItems.findIndex((item) =>
    Boolean(item.coverImage),
  );

  const hasSourceData = sourceSummaryLoaded || Boolean(sourceSummary);
  const homeSourcesInitialLoading = sourceSummaryLoading && !hasSourceData;
  const isHomeFullyEmpty =
    hasSourceData &&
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
    const scrollContainer = contentScrollRef.current;
    if (typeof scrollContainer?.scrollTo === "function") {
      scrollContainer.scrollTo({ top: 0, left: 0, behavior: "smooth" });
    }
    window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
  }, []);

  const openCollection = (collectionId: CollectionId) => {
    if (collectionId === "podcast") {
      openPodcastHub();
      return;
    }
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
    scrollToTop();
  };

  const goHome = () => {
    refreshSourcePreviews();
    void loadDashboard();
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

  const activeCollectionPanel =
    activeCollectionId &&
    activeCollection &&
    (view === "collection" || view === "source")
      ? (() => {
          const panelSourceId = view === "source" ? activeSourceId : null;
          const commonProps = {
            collectionDescription: activeCollection.description,
            collectionTitle: activeCollection.title,
            onBack: goBack,
            onNavigateMode: (path: string) => navigate(path),
            onOpenSource: openSource,
            sourceId: panelSourceId,
          };

          switch (activeCollectionId) {
            case "reading":
              return <ReadingCollectionPanel {...commonProps} />;
            case "audiobook":
              return <AudiobookCollectionPanel {...commonProps} />;
            case "visual-reading":
              return <VisualReadingCollectionPanel {...commonProps} />;
            case "podcast":
              return (
                <PodcastCollectionPanel
                  collectionDescription={activeCollection.description}
                  collectionTitle={activeCollection.title}
                  onBack={goBack}
                  onOpenPodcastHub={openPodcastHub}
                  onOpenSource={openSource}
                />
              );
            default:
              return null;
          }
        })()
      : null;
  const showHomeLoadingSkeleton = loading && view === "home";
  const showHomeError = Boolean(error) && view === "home";

  return (
    <div className="relative h-safe-viewport overflow-hidden bg-surface-canvas font-sans text-text-primary flex flex-col">
      <AppTopNav
        activeTab={activeTab}
        onHomeClick={goHome}
        onTabClick={handleTabClick}
      />

      {podcastRouteOpening ? (
        <div
          role="status"
          aria-live="polite"
          className="fixed inset-0 z-[70] flex items-center justify-center bg-surface-canvas/70 px-6 backdrop-blur-sm"
        >
          <div className="flex items-center gap-3 rounded-2xl border border-border bg-surface-card/95 px-5 py-4 shadow-2xl">
            <Loader2 className="h-5 w-5 animate-spin text-action-primary-bg" />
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
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 h-[600px] w-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 h-[800px] w-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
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

        {showHomeLoadingSkeleton ? (
          <NavDashboardLoadingSkeleton />
        ) : showHomeError ? (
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
                className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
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
                      className="inline-flex items-center gap-1.5 rounded-full border border-border-default bg-surface-raised px-3 py-1.5 text-xs font-semibold text-text-secondary transition hover:border-action-primary-bg/40 hover:text-text-primary"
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
                      <p className="mb-1 inline-flex items-center gap-2 rounded-full border border-border-default bg-surface-raised px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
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
                                  const targetCollection =
                                    item.sourceCollectionId || "reading";
                                  if (targetCollection === "podcast") {
                                    openPodcastHub();
                                    return;
                                  }
                                  setSearchParams({
                                    collection: targetCollection,
                                    source: sourceCardId,
                                  });
                                  scrollToTop();
                                }}
                                className="inline-flex items-center gap-1 rounded-full border border-border-default bg-surface-raised px-2 py-0.5 text-[10px] font-semibold text-text-secondary sm:px-2.5 sm:py-1 sm:text-[11px]"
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
                          className="rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse shadow-sm"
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
                          className="rounded-full border border-border bg-surface-raised px-4 py-2 text-sm font-semibold text-text-secondary transition-colors hover:border-action-primary-bg/40 hover:text-text-primary"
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
                    <span className="rounded-full border border-border-default bg-surface-raised px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted sm:px-3 sm:text-xs">
                      {collections.length} Collections
                    </span>
                  </div>

                  {homeSourcesInitialLoading ? (
                    <NavCollectionsLoadingSkeleton />
                  ) : sourcesError && !hasSourceData ? (
                    <div className="rounded-2xl border border-border-default bg-surface-card/95 p-5 shadow-xl backdrop-blur-xl">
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
                        className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-xs font-semibold text-text-inverse"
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
                          className="group flex items-center justify-between gap-3 rounded-2xl border border-border bg-surface-card/95 p-4 text-left shadow-xl backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5 hover:border-action-primary-bg/30 sm:gap-5 sm:rounded-[2rem] sm:p-6"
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

        {view !== "home" && activeCollectionPanel}
      </div>
    </div>
  );
}
