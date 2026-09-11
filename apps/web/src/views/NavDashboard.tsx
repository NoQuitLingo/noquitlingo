import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ComponentType,
  type TouchEvent,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  pickRandomPreviewSources,
  subscribeContentProgressChanged,
} from "@lumoralingo/shared";
import {
  BookOpen,
  Download,
  Headphones,
  Images,
  ListMusic,
  Loader2,
  Radio,
  Search,
} from "lucide-react";

import { getContinueItems, getSourceSummary } from "../api/navDashboard";
import {
  CLIENT_CACHE_LIMITS,
  type CacheReadResult,
} from "@lumoralingo/shared/client-cache";
import { getWebClientCache } from "../lib/webClientCache";
import AppTopNav from "../components/layout/AppTopNav";
import { APP_TOP_NAV_TABS } from "../components/layout/appTopNavConfig";
import {
  BackChevronIcon,
  ForwardChevronIcon,
} from "../components/ui/DirectionalIcons";
import NavNoHistoryTaskHero, {
  type NavNoHistoryTaskHeroAction,
} from "../components/nav/NavNoHistoryTaskHero";
import { isNavFullyEmpty } from "../utils/navEmptyState";
import {
  getLogicalForwardDragDistance,
  getLogicalHorizontalScrollOffset,
  getMaximumHorizontalScroll,
  getPhysicalHorizontalScrollOffset,
} from "../utils/logicalHorizontalScroll";
import {
  applyDashboardRequestError,
  finishDashboardRequestLoading,
  isCurrentDashboardRequest,
} from "./navDashboard/dashboardRequestState";
import { loadDashboardHomeBootstrap } from "./navDashboard/loadDashboardBootstrap";
import { preloadPodcastRoute } from "./navDashboard/podcastRoutePreload";
import { AudiobookCollectionPanel } from "./navDashboard/AudiobookCollectionPanel";
import { PodcastCollectionPanel } from "./navDashboard/PodcastCollectionPanel";
import { ReadingCollectionPanel } from "./navDashboard/ReadingCollectionPanel";
import { VisualReadingCollectionPanel } from "./navDashboard/VisualReadingCollectionPanel";
import { CoverCard, elevatedCardClass } from "./navDashboard/coverCard";
import { StackedContinueCard } from "./navDashboard/stackedContinueCard";
import {
  NavCollectionsLoadingSkeleton,
  NavDashboardLoadingSkeleton,
} from "./navDashboard/NavDashboardSkeleton";
import { groupContinueItems } from "./navDashboard/continueItems";
import { buildSourceSummaryPreviewSources } from "./navDashboard/sourceCards";
import { buildNavActivityContribution } from "../currentActivity/buildNavActivityContribution";
import { useActivitySource } from "../utils/currentActivity";
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../utils/actionFailureReporting";
import type {
  CollectionId,
  ContinueApiItem,
  ContinueItem,
  SourceCard,
  SourceSummaryResponse,
} from "./navDashboard/types";

const PODCAST_SOURCE_ENTRY_PATH = "/podcast";
const HOME_COLLECTION_PREVIEW_LIMIT = 12;
const COLLECTION_PULL_ENTER_THRESHOLD = 56;
const COLLECTION_PULL_MAX_OFFSET = 72;
const COLLECTION_DESKTOP_PAGE_RATIO = 0.8;

const isStackedContinueItem = (item: ContinueItem) =>
  (item.stackCount ?? 1) > 1 && (item.stackedItems?.length ?? 0) > 1;

const continueItemSlotClass = (item: ContinueItem) => {
  if (!isStackedContinueItem(item)) {
    return "min-w-[132px] max-w-[132px] sm:min-w-[170px] sm:max-w-[170px]";
  }
  if (item.stackTransition === "completed_to_next") {
    return "min-w-[156px] max-w-[156px] sm:min-w-[194px] sm:max-w-[194px]";
  }

  return (item.stackedItems?.length ?? 0) >= 3
    ? "min-w-[208px] max-w-[208px] sm:min-w-[264px] sm:max-w-[264px]"
    : "min-w-[180px] max-w-[180px] sm:min-w-[224px] sm:max-w-[224px]";
};

const COLLECTION_IDS: CollectionId[] = [
  "reading",
  "podcast",
  "audiobook",
  "visual-reading",
];

const COLLECTION_ICONS: Record<
  CollectionId,
  ComponentType<{ className?: string }>
> = {
  reading: BookOpen,
  podcast: Radio,
  audiobook: Headphones,
  "visual-reading": Images,
};

const COLLECTION_SETUP_PATHS: Record<CollectionId, string> = {
  reading: "/sources",
  podcast: "/podcast/search",
  audiobook: "/sources",
  "visual-reading": "/comic",
};

const getValidCollectionId = (value: string | null): CollectionId | null =>
  COLLECTION_IDS.find((id) => id === value) || null;

function PodcastHubHints({ testId }: { testId: string }) {
  const iconClass = "h-3.5 w-3.5 text-text-muted";

  return (
    <span
      aria-hidden="true"
      data-testid={testId}
      className="flex items-center gap-1"
    >
      <span className="flex h-6 w-6 items-center justify-center rounded-full border border-border-default bg-surface-card/95 shadow-sm">
        <Search className={iconClass} />
      </span>
      <span className="flex h-6 w-6 items-center justify-center rounded-full border border-border-default bg-surface-card/95 shadow-sm">
        <Download className={iconClass} />
      </span>
      <span className="flex h-6 w-6 items-center justify-center rounded-full border border-border-default bg-surface-card/95 shadow-sm">
        <ListMusic className={iconClass} />
      </span>
    </span>
  );
}

export default function NavDashboard() {
  const { t, formatMessage, formatter, locale, direction } = useI18n();
  const navigate = useNavigate();
  const collectionMeta = useMemo<
    Record<
      CollectionId,
      {
        title: string;
        subtitle: string;
        description: string;
        icon: ComponentType<{ className?: string }>;
      }
    >
  >(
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
  const collectionEmptyMeta = useMemo<
    Record<
      CollectionId,
      {
        setupDescription: string;
        setupActionLabel: string;
        setupPath: string;
        browseActionLabel: string;
        browseDescription: (count: number) => string;
        heroLabel: string;
      }
    >
  >(
    () => ({
      reading: {
        setupDescription: t("navigation:dashboard.empty.reading.description"),
        setupActionLabel: t("navigation:dashboard.empty.reading.setup"),
        setupPath: COLLECTION_SETUP_PATHS.reading,
        browseActionLabel: t("navigation:dashboard.empty.reading.browse"),
        browseDescription: describeSourceAvailability,
        heroLabel: t("navigation:dashboard.empty.reading.hero"),
      },
      podcast: {
        setupDescription: t("navigation:dashboard.empty.podcast.description"),
        setupActionLabel: t("navigation:dashboard.empty.podcast.setup"),
        setupPath: COLLECTION_SETUP_PATHS.podcast,
        browseActionLabel: t("navigation:dashboard.empty.podcast.browse"),
        browseDescription: describeSourceAvailability,
        heroLabel: t("navigation:dashboard.empty.podcast.hero"),
      },
      audiobook: {
        setupDescription: t("navigation:dashboard.empty.audiobook.description"),
        setupActionLabel: t("navigation:dashboard.empty.audiobook.setup"),
        setupPath: COLLECTION_SETUP_PATHS.audiobook,
        browseActionLabel: t("navigation:dashboard.empty.audiobook.browse"),
        browseDescription: describeSourceAvailability,
        heroLabel: t("navigation:dashboard.empty.audiobook.hero"),
      },
      "visual-reading": {
        setupDescription: t(
          "navigation:dashboard.empty.visualReading.description",
        ),
        setupActionLabel: t("navigation:dashboard.empty.visualReading.setup"),
        setupPath: COLLECTION_SETUP_PATHS["visual-reading"],
        browseActionLabel: t("navigation:dashboard.empty.visualReading.browse"),
        browseDescription: describeSourceAvailability,
        heroLabel: t("navigation:dashboard.empty.visualReading.hero"),
      },
    }),
    [locale, t],
  );

  function describeSourceAvailability(count: number) {
    return t("navigation:dashboard.sourceAvailable", {
      count,
      formattedCount: formatter.formatNumber(count),
    });
  }
  const [searchParams, setSearchParams] = useSearchParams();
  const activeCollectionId = getValidCollectionId(
    searchParams.get("collection"),
  );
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
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [sourcesError, setSourcesError] = useState<MessageDescriptor | null>(
    null,
  );
  const errorMessage = error ? formatMessage(error) : null;
  const sourcesErrorMessage = sourcesError ? formatMessage(sourcesError) : null;

  const [sourceSummary, setSourceSummary] =
    useState<SourceSummaryResponse | null>(null);
  const [continueRecords, setContinueRecords] = useState<ContinueApiItem[]>([]);
  const [sourcePreviewRefreshKey, setSourcePreviewRefreshKey] = useState(0);
  const [collectionPullState, setCollectionPullState] = useState<{
    collectionId: CollectionId;
    startX: number;
    startY: number;
    offset: number;
    ready: boolean;
  } | null>(null);
  const [collectionRailScrollState, setCollectionRailScrollState] = useState<
    Partial<
      Record<
        CollectionId,
        {
          canScrollBackward: boolean;
          canScrollForward: boolean;
        }
      >
    >
  >({});
  const contentScrollRef = useRef<HTMLDivElement | null>(null);
  const collectionScrollOffsetsRef = useRef<
    Partial<Record<CollectionId, number>>
  >({});
  const pendingCollectionScrollRestoreRef = useRef<CollectionId | null>(null);
  const dashboardRequestVersionRef = useRef(0);
  const dashboardAbortRef = useRef<AbortController | null>(null);
  const cacheDeniedRef = useRef(false);
  const displayTimersRef = useRef<
    Partial<
      Record<"navigation" | "user-state-preview", ReturnType<typeof setTimeout>>
    >
  >({});
  const collectionPullStateRef = useRef<typeof collectionPullState>(null);
  const collectionRailRefs = useRef<
    Partial<Record<CollectionId, HTMLDivElement | null>>
  >({});

  const refreshSourcePreviews = useCallback(() => {
    setSourcePreviewRefreshKey((value) => value + 1);
  }, []);

  const loadDashboard = useCallback(
    async (options?: { silent?: boolean; force?: boolean }) => {
      const silent = options?.silent === true;
      const force = options?.force ?? true;
      if (force) cacheDeniedRef.current = false;
      dashboardAbortRef.current?.abort();
      const controller = new AbortController();
      dashboardAbortRef.current = controller;
      if (!silent) {
        setLoading(true);
      }
      setError(null);
      setSourcesError(null);
      setSourceSummaryLoading(true);
      const requestVersion = ++dashboardRequestVersionRef.current;
      let summaryDisplayUntil = Infinity;
      const current = () =>
        !controller.signal.aborted &&
        requestVersion === dashboardRequestVersionRef.current;
      const armDisplayExpiry = (
        domain: "navigation" | "user-state-preview",
        updatedAt: number,
      ) => {
        clearTimeout(displayTimersRef.current[domain]);
        displayTimersRef.current[domain] = setTimeout(
          () => {
            if (domain === "navigation") {
              setSourceSummary(null);
              setSourceSummaryLoaded(false);
              setSourceSummaryLoading(false);
              setSourcesError(
                describeMessage("navigation:dashboard.errors.sourcesMessage"),
              );
            } else {
              setContinueRecords([]);
              setLoading(false);
              setError(
                describeMessage("navigation:dashboard.errors.homeMessage"),
              );
            }
          },
          Math.max(
            0,
            updatedAt +
              CLIENT_CACHE_LIMITS.domains[domain].displayMs -
              Date.now(),
          ),
        );
      };
      const publishContinue = (
        result: CacheReadResult<{ items: ContinueApiItem[] }>,
      ) => {
        if (!current()) return;
        armDisplayExpiry("user-state-preview", result.updatedAt);
        setContinueRecords(result.data.items);
        setLoading(false);
        setError(
          result.refreshFailed
            ? describeMessage("navigation:dashboard.errors.homeMessage")
            : null,
        );
      };
      const publishSummary = (
        result: CacheReadResult<SourceSummaryResponse>,
      ) => {
        if (!current()) return;
        summaryDisplayUntil =
          result.updatedAt + CLIENT_CACHE_LIMITS.domains.navigation.displayMs;
        armDisplayExpiry("navigation", result.updatedAt);
        setSourceSummary(result.data);
        setSourceSummaryLoaded(true);
        setSourceSummaryLoading(false);
        setSourcesError(
          result.refreshFailed
            ? describeMessage("navigation:dashboard.errors.sourcesMessage")
            : null,
        );
      };
      try {
        const bootstrap = loadDashboardHomeBootstrap<
          ContinueApiItem,
          SourceSummaryResponse
        >({
          getContinueItems: () =>
            getContinueItems({
              signal: controller.signal,
              force,
              onData: publishContinue,
            }),
          getSourceSummary: () =>
            getSourceSummary(
              {
                previewLimit: HOME_COLLECTION_PREVIEW_LIMIT,
              },
              { signal: controller.signal, force, onData: publishSummary },
            ) as Promise<SourceSummaryResponse>,
        });

        void bootstrap.sourceSummary
          .then((summary) => {
            // Desktop overlays may finish after a stale remote snapshot expires.
            if (!current() || Date.now() >= summaryDisplayUntil) return;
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

            const feedback = resolveWebActionFailure(
              e,
              {
                titleDescriptor: describeMessage(
                  "navigation:dashboard.errors.sourcesTitle",
                ),
                messageDescriptor: describeMessage(
                  "navigation:dashboard.errors.sourcesMessage",
                ),
              },
              { operation: "home.sources.load" },
            );
            setSourcesError(feedback.messageDescriptor);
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
        if (!current()) return;
        reportWebActionFailure(e, { operation: "home.continue.load" });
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
    void loadDashboard({ force: false });
    const unsubscribe = getWebClientCache().subscribe((change) => {
      const domains = change.domains;
      if (
        domains &&
        !domains.includes("navigation") &&
        !domains.includes("user-state-preview")
      )
        return;
      dashboardRequestVersionRef.current++;
      dashboardAbortRef.current?.abort();
      // A background update must not empty the dashboard or renew its display
      // lifetime. Keep the previous expiry timers armed until fresh data arrives.
      if (change.mode !== "refresh") {
        for (const timer of Object.values(displayTimersRef.current))
          clearTimeout(timer);
        if (!domains || domains.includes("navigation")) {
          setSourceSummary(null);
          setSourceSummaryLoaded(false);
          setSourceSummaryLoading(false);
        }
        if (!domains || domains.includes("user-state-preview")) {
          setContinueRecords([]);
          setLoading(false);
        }
      }
      if (change.kind === "denied") {
        cacheDeniedRef.current = true;
        setError(describeMessage("navigation:dashboard.errors.homeMessage"));
        setSourcesError(
          describeMessage("navigation:dashboard.errors.sourcesMessage"),
        );
        return;
      }
      if (change.kind === "scope") cacheDeniedRef.current = false;
      if (change.scope && !cacheDeniedRef.current)
        void loadDashboard({ silent: true, force: false });
    });
    return () => {
      unsubscribe();
      dashboardRequestVersionRef.current++;
      dashboardAbortRef.current?.abort();
      for (const timer of Object.values(displayTimersRef.current))
        clearTimeout(timer);
    };
  }, [loadDashboard, locale]);

  useEffect(() => {
    return subscribeContentProgressChanged(() => {
      // All continue-capable domains share this read model, but not their write authority.
      if (!getWebClientCache().getScope()) void loadDashboard({ silent: true });
    });
  }, [loadDashboard]);

  useEffect(() => {
    let lastAttempt = Date.now();
    const refresh = () => {
      if (
        document.visibilityState !== "visible" ||
        cacheDeniedRef.current ||
        Date.now() - lastAttempt < 30_000
      )
        return;
      lastAttempt = Date.now();
      void loadDashboard({ silent: true, force: false });
    };
    document.addEventListener("visibilitychange", refresh);
    window.addEventListener("online", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      window.removeEventListener("online", refresh);
    };
  }, [loadDashboard]);

  useEffect(() => {
    if (view === "home") {
      setActiveTab("home");
      refreshSourcePreviews();
    }
  }, [refreshSourcePreviews, view]);

  const sourceSummaryPreviewSources = useMemo<
    Record<CollectionId, SourceCard[]>
  >(
    () =>
      buildSourceSummaryPreviewSources(sourceSummary, {
        formatNumber: formatter.formatNumber,
        t,
      }),
    [formatter, sourceSummary, t],
  );

  const collectionCounts = useMemo<Record<CollectionId, number>>(() => {
    const counts = {} as Record<CollectionId, number>;
    for (const id of COLLECTION_IDS) {
      counts[id] = sourceSummary?.collections?.[id]?.count || 0;
    }
    return counts;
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
  const visibleCollections = collections;
  const visibleCollectionIds = useMemo<CollectionId[]>(
    () => visibleCollections.map((collection) => collection.id),
    [visibleCollections],
  );

  const homePreviewSources = useMemo<Record<CollectionId, SourceCard[]>>(() => {
    void sourcePreviewRefreshKey;
    const previewSources = sourceSummaryPreviewSources;
    return {
      reading: pickRandomPreviewSources(
        previewSources.reading,
        HOME_COLLECTION_PREVIEW_LIMIT,
      ),
      podcast: pickRandomPreviewSources(
        previewSources.podcast,
        HOME_COLLECTION_PREVIEW_LIMIT,
      ),
      audiobook: pickRandomPreviewSources(
        previewSources.audiobook,
        HOME_COLLECTION_PREVIEW_LIMIT,
      ),
      "visual-reading": pickRandomPreviewSources(
        previewSources["visual-reading"],
        HOME_COLLECTION_PREVIEW_LIMIT,
      ),
    };
  }, [sourcePreviewRefreshKey, sourceSummaryPreviewSources]);

  const activeCollection =
    activeCollectionId === null
      ? null
      : collections.find(
          (collection) => collection.id === activeCollectionId,
        ) || null;

  const continueItems = useMemo<ContinueItem[]>(() => {
    return groupContinueItems(continueRecords, {
      formatNumber: formatter.formatNumber,
      t,
    });
  }, [continueRecords, formatter, t]);
  const priorityContinueCoverIndex = continueItems
    .slice(0, 5)
    .findIndex((item) => Boolean(item.coverImage));
  const activeSourceCard = useMemo(() => {
    if (!activeSourceId) return null;
    const sources = activeCollectionId
      ? sourceSummaryPreviewSources[activeCollectionId] || []
      : Object.values(sourceSummaryPreviewSources).flat();
    return sources.find((source) => source.id === activeSourceId) || null;
  }, [activeCollectionId, activeSourceId, sourceSummaryPreviewSources]);
  const activitySourcePreviews = useMemo(() => {
    if (view === "source" && activeSourceCard) {
      return [activeSourceCard];
    }
    if (activeCollectionId) {
      return sourceSummaryPreviewSources[activeCollectionId] || [];
    }
    return Object.values(homePreviewSources).flat();
  }, [
    activeCollectionId,
    activeSourceCard,
    homePreviewSources,
    sourceSummaryPreviewSources,
    view,
  ]);
  const navActivityContribution = useMemo(
    () =>
      buildNavActivityContribution({
        view,
        activeCollection,
        activeSource: activeSourceCard,
        collections: visibleCollections,
        continueItems,
        sourcePreviews: activitySourcePreviews,
        loading: loading || sourceSummaryLoading,
        error: errorMessage || sourcesErrorMessage,
      }),
    [
      activeCollection,
      activeSourceCard,
      continueItems,
      errorMessage,
      activitySourcePreviews,
      loading,
      sourceSummaryLoading,
      sourcesErrorMessage,
      visibleCollections,
      view,
    ],
  );
  const navActivitySignature = useMemo(() => {
    const continueSignature = continueItems
      .slice(0, 5)
      .map((item) => `${item.id}:${Math.round(item.progress || 0)}`)
      .join("|");
    const previewSignature = activitySourcePreviews
      .slice(0, 8)
      .map((source) => source.id)
      .join("|");
    return [
      view,
      activeCollectionId || "",
      activeSourceId || "",
      continueSignature,
      previewSignature,
      loading ? "loading" : "ready",
      sourceSummaryLoading ? "sources-loading" : "sources-ready",
      errorMessage || sourcesErrorMessage || "",
    ].join(";");
  }, [
    activeCollectionId,
    activeSourceId,
    continueItems,
    errorMessage,
    activitySourcePreviews,
    loading,
    sourceSummaryLoading,
    sourcesErrorMessage,
    view,
  ]);

  useActivitySource("web:nav-dashboard", {
    contribution: navActivityContribution,
    role: "primary",
    attention: "visible",
    signature: navActivitySignature,
  });

  const hasSourceData = sourceSummaryLoaded || Boolean(sourceSummary);
  const homeSourcesInitialLoading = sourceSummaryLoading && !hasSourceData;
  const isNoHistoryAndAllSourcesEmpty =
    hasSourceData &&
    isNavFullyEmpty({
      continueItemsCount: continueItems.length,
      collectionCounts,
    });
  const isNoHistoryHomeState =
    !loading && !error && hasSourceData && continueItems.length === 0;

  const scrollToTop = useCallback(() => {
    const scrollContainer = contentScrollRef.current;
    if (typeof scrollContainer?.scrollTo === "function") {
      scrollContainer.scrollTo({ top: 0, left: 0, behavior: "smooth" });
    }
    window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
  }, []);

  useLayoutEffect(() => {
    if (
      view !== "collection" ||
      !activeCollectionId ||
      pendingCollectionScrollRestoreRef.current !== activeCollectionId
    ) {
      return;
    }

    const scrollContainer = contentScrollRef.current;
    if (!scrollContainer) return;

    const top = collectionScrollOffsetsRef.current[activeCollectionId] ?? 0;
    pendingCollectionScrollRestoreRef.current = null;
    if (typeof scrollContainer.scrollTo === "function") {
      scrollContainer.scrollTo({ top, left: 0, behavior: "auto" });
    } else {
      scrollContainer.scrollTop = top;
    }
  }, [activeCollectionId, view]);

  const setCollectionPull = useCallback((state: typeof collectionPullState) => {
    collectionPullStateRef.current = state;
    setCollectionPullState(state);
  }, []);

  const isScrolledToLogicalEnd = (element: HTMLElement) => {
    const maximum = getMaximumHorizontalScroll(element);
    const offset = getLogicalHorizontalScrollOffset(element, direction);
    return maximum <= 0 || maximum - offset <= 2;
  };

  const updateCollectionRailScrollState = useCallback(
    (collectionId: CollectionId, element: HTMLElement | null) => {
      if (!element) return;
      const maximum = getMaximumHorizontalScroll(element);
      const offset = getLogicalHorizontalScrollOffset(element, direction);
      const nextState = {
        canScrollBackward: offset > 2,
        canScrollForward: maximum - offset > 2,
      };
      setCollectionRailScrollState((prev) => {
        const current = prev[collectionId];
        if (
          current?.canScrollBackward === nextState.canScrollBackward &&
          current?.canScrollForward === nextState.canScrollForward
        ) {
          return prev;
        }
        return { ...prev, [collectionId]: nextState };
      });
    },
    [direction],
  );

  const registerCollectionRail = useCallback(
    (collectionId: CollectionId, element: HTMLDivElement | null) => {
      collectionRailRefs.current[collectionId] = element;
      if (!element || typeof window === "undefined") return;
      window.requestAnimationFrame(() => {
        updateCollectionRailScrollState(collectionId, element);
      });
    },
    [updateCollectionRailScrollState],
  );

  const pageCollectionRail = (
    collectionId: CollectionId,
    logicalDirection: -1 | 1,
  ) => {
    const element = collectionRailRefs.current[collectionId];
    if (!element) return;
    const currentOffset = getLogicalHorizontalScrollOffset(element, direction);
    const pageDistance = Math.max(
      1,
      Math.floor(element.clientWidth * COLLECTION_DESKTOP_PAGE_RATIO),
    );
    const targetOffset = currentOffset + logicalDirection * pageDistance;
    element.scrollTo({
      left: getPhysicalHorizontalScrollOffset(targetOffset, element, direction),
      behavior: "smooth",
    });
  };

  const openCollection = (collectionId: CollectionId) => {
    if (collectionId === "podcast") {
      openPodcastHub();
      return;
    }
    collectionScrollOffsetsRef.current[collectionId] = 0;
    pendingCollectionScrollRestoreRef.current = null;
    setSearchParams({ collection: collectionId });
    scrollToTop();
  };

  const handleCollectionRailTouchStart = (
    collectionId: CollectionId,
    event: TouchEvent<HTMLDivElement>,
  ) => {
    const touch = event.touches[0];
    if (!touch) return;
    setCollectionPull({
      collectionId,
      startX: touch.clientX,
      startY: touch.clientY,
      offset: 0,
      ready: false,
    });
  };

  const handleCollectionRailTouchMove = (
    collectionId: CollectionId,
    event: TouchEvent<HTMLDivElement>,
  ) => {
    const state = collectionPullStateRef.current;
    const touch = event.touches[0];
    if (!state || state.collectionId !== collectionId || !touch) return;

    const forwardDistance = getLogicalForwardDragDistance(
      state.startX,
      touch.clientX,
      direction,
    );
    const dy = Math.abs(state.startY - touch.clientY);
    if (dy > Math.abs(forwardDistance)) return;
    if (forwardDistance <= 0 || !isScrolledToLogicalEnd(event.currentTarget)) {
      setCollectionPull({ ...state, offset: 0, ready: false });
      return;
    }

    const offset = Math.min(COLLECTION_PULL_MAX_OFFSET, forwardDistance * 0.55);
    setCollectionPull({
      ...state,
      offset,
      ready: offset >= COLLECTION_PULL_ENTER_THRESHOLD,
    });
  };

  const finishCollectionRailPull = (collectionId: CollectionId) => {
    const state = collectionPullStateRef.current;
    setCollectionPull(null);
    if (state?.collectionId === collectionId && state.ready) {
      openCollection(collectionId);
    }
  };

  const openSetupDestination = (collectionId: CollectionId) => {
    navigate(collectionEmptyMeta[collectionId].setupPath);
  };

  const noHistoryHeroProps: {
    title?: string;
    description?: string;
    actions: NavNoHistoryTaskHeroAction[];
  } = (() => {
    if (isNoHistoryAndAllSourcesEmpty) {
      return {
        title: t("navigation:dashboard.home.allEmptyTitle"),
        description: t("navigation:dashboard.home.allEmptyDescription"),
        actions: [
          {
            id: "podcast-search",
            label: t("navigation:dashboard.actions.findPodcasts"),
            onClick: () => openSetupDestination("podcast"),
            variant: "primary",
          },
          {
            id: "sources",
            label: t("navigation:dashboard.actions.openSources"),
            onClick: () => navigate("/sources"),
          },
          {
            id: "visual-reading",
            label: t("navigation:dashboard.actions.openVisualReading"),
            onClick: () => openSetupDestination("visual-reading"),
          },
        ],
      };
    }

    const actions: NavNoHistoryTaskHeroAction[] = [];
    for (const collectionId of visibleCollectionIds) {
      if ((collectionCounts[collectionId] || 0) <= 0) continue;
      actions.push({
        id: collectionId,
        label: collectionEmptyMeta[collectionId].heroLabel,
        onClick: () => openCollection(collectionId),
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
                onClick: () => openSetupDestination("podcast"),
                variant: "primary",
              },
            ],
    };
  })();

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

    const collectionTop =
      view === "collection" && activeCollectionId === source.collectionId
        ? (contentScrollRef.current?.scrollTop ?? 0)
        : 0;
    collectionScrollOffsetsRef.current[source.collectionId] = collectionTop;
    pendingCollectionScrollRestoreRef.current = source.collectionId;
    setSearchParams({ collection: source.collectionId, source: source.id });
    scrollToTop();
  };

  const goHome = () => {
    pendingCollectionScrollRestoreRef.current = null;
    refreshSourcePreviews();
    void loadDashboard();
    setSearchParams({});
    scrollToTop();
  };

  const goBack = () => {
    if (view === "source") {
      if (activeCollectionId) {
        if (pendingCollectionScrollRestoreRef.current !== activeCollectionId) {
          collectionScrollOffsetsRef.current[activeCollectionId] = 0;
          pendingCollectionScrollRestoreRef.current = activeCollectionId;
        }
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
  const hasAnyHomeData = continueRecords.length > 0 || hasSourceData;
  const showHomeLoadingSkeleton = loading && !hasAnyHomeData && view === "home";
  const showHomeError = Boolean(error) && !hasAnyHomeData && view === "home";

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
          <div className="flex items-center gap-3 rounded-2xl border border-border bg-surface-card/95 px-5 py-4 shadow-float">
            <Loader2 className="h-5 w-5 animate-spin text-action-primary-bg" />
            <div>
              <p className="text-sm font-bold text-text-primary">
                {t("navigation:dashboard.openingPodcast.title")}
              </p>
              <p className="text-xs text-text-muted">
                {t("navigation:dashboard.openingPodcast.message")}
              </p>
            </div>
          </div>
        </div>
      ) : null}

      <div
        ref={contentScrollRef}
        data-testid="nav-dashboard-scroll-root"
        className="relative flex-1 min-h-0 overflow-y-auto overscroll-y-contain pb-24 lg:pb-0"
      >
        <div className="fixed inset-0 pointer-events-none bg-gradient-to-b from-surface-raised via-surface-card to-surface-canvas" />
        <div className="fixed inset-0 opacity-30 pointer-events-none">
          <div className="absolute top-0 left-1/4 h-[600px] w-[600px] bg-gradient-radial from-action-primary-bg/15 via-transparent to-transparent blur-3xl" />
          <div className="absolute bottom-0 right-1/4 h-[800px] w-[800px] bg-gradient-radial from-action-secondary-bg/15 via-transparent to-transparent blur-3xl" />
        </div>
        <div
          className="fixed inset-0 pointer-events-none opacity-[0.02]"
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
              <h1 className="text-lg font-semibold text-text-primary">
                {t("navigation:dashboard.errors.homeTitle")}
              </h1>
              <p className="mt-2 text-sm text-text-muted">{errorMessage}</p>
              <button
                type="button"
                onClick={() => void loadDashboard()}
                className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
              >
                {t("common:actions.retry")}
              </button>
            </div>
          </main>
        ) : null}

        {(!loading || hasAnyHomeData) &&
          (!error || hasAnyHomeData) &&
          view === "home" && (
            <main
              className={`relative z-10 mx-auto w-full max-w-6xl px-5 pt-8 lg:px-10 ${
                isNoHistoryHomeState
                  ? "pb-12 lg:min-h-[calc(100dvh-9rem-var(--lumoralingo-titlebar-height,0px))]"
                  : "pb-12"
              }`}
            >
              <>
                {errorMessage ? (
                  <div
                    role="alert"
                    className={`${elevatedCardClass} mb-6 rounded-2xl p-4`}
                  >
                    <h2 className="text-sm font-semibold text-text-primary">
                      {t("navigation:dashboard.errors.homeTitle")}
                    </h2>
                    <p className="mt-1 text-sm text-text-muted">
                      {errorMessage}
                    </p>
                    <button
                      type="button"
                      onClick={() => void loadDashboard({ silent: true })}
                      className="mt-3 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
                    >
                      {t("common:actions.retry")}
                    </button>
                  </div>
                ) : null}
                <section className="mb-7 sm:mb-10" aria-busy={loading}>
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <h1 className="text-2xl font-bold tracking-tight text-text-primary sm:text-3xl lg:text-4xl">
                        {t("navigation:dashboard.home.continueTitle")}
                      </h1>
                    </div>
                  </div>

                  {continueItems.length > 0 ? (
                    <div
                      className="-mx-1 flex items-stretch gap-3 overflow-x-auto overflow-y-hidden px-1 pb-1 pt-5 no-scrollbar sm:gap-4 sm:pb-2"
                      data-testid="continue-items-rail"
                    >
                      {continueItems.slice(0, 5).map((item, index) => {
                        const isStacked = isStackedContinueItem(item);

                        return (
                          <div
                            key={item.id}
                            className={`group flex shrink-0 flex-col ${continueItemSlotClass(item)}`}
                            data-continue-card-layout={
                              isStacked ? "stacked" : "single"
                            }
                          >
                            <button
                              type="button"
                              onClick={() => navigate(item.path)}
                              className="flex w-full flex-1 flex-col text-start"
                            >
                              <StackedContinueCard
                                item={item}
                                imagePriority={
                                  index === priorityContinueCoverIndex
                                    ? "high"
                                    : undefined
                                }
                              />
                              <div
                                className={`mt-2 min-h-[38px] sm:mt-3 sm:min-h-[44px] ${
                                  isStacked
                                    ? "w-[132px] self-center sm:w-[170px]"
                                    : ""
                                }`}
                                data-continue-card-copy="true"
                              >
                                <p className="truncate text-xs font-bold text-text-primary sm:text-sm">
                                  {item.title}
                                </p>
                                <p className="truncate text-[11px] text-text-muted sm:text-xs">
                                  {item.subtitle}
                                </p>
                              </div>
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  ) : !loading && !error ? (
                    <NavNoHistoryTaskHero
                      title={noHistoryHeroProps.title}
                      description={noHistoryHeroProps.description}
                      actions={noHistoryHeroProps.actions}
                    />
                  ) : null}
                </section>

                <section>
                  {homeSourcesInitialLoading ? (
                    <NavCollectionsLoadingSkeleton />
                  ) : sourcesError && !hasSourceData ? (
                    <div className="rounded-2xl border border-border-default bg-surface-card/95 p-5 shadow-card backdrop-blur-xl">
                      <p className="text-sm font-semibold text-text-primary">
                        {t("navigation:dashboard.errors.sourcesTitle")}
                      </p>
                      <p className="mt-1 text-sm text-text-muted">
                        {sourcesErrorMessage}
                      </p>
                      <button
                        type="button"
                        onClick={() => void loadDashboard({ silent: true })}
                        className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-xs font-semibold text-text-inverse"
                      >
                        {t("common:actions.retry")}
                      </button>
                    </div>
                  ) : (
                    <div className="space-y-6 sm:space-y-7">
                      {visibleCollections.map((collection) => {
                        const previews = homePreviewSources[collection.id];
                        const emptyMeta = collectionEmptyMeta[collection.id];
                        const pullOffset =
                          collectionPullState?.collectionId === collection.id
                            ? collectionPullState.offset
                            : 0;
                        const isPullingCollection =
                          collectionPullState?.collectionId === collection.id;
                        const pullReady =
                          collectionPullState?.collectionId === collection.id &&
                          collectionPullState.ready;
                        const pullProgress = Math.min(
                          1,
                          pullOffset / COLLECTION_PULL_ENTER_THRESHOLD,
                        );
                        const railScrollState = collectionRailScrollState[
                          collection.id
                        ] || {
                          canScrollBackward: false,
                          canScrollForward: false,
                        };
                        const isAtRailEnd =
                          railScrollState.canScrollBackward &&
                          !railScrollState.canScrollForward;

                        return (
                          <section
                            key={collection.id}
                            className="group/collection"
                          >
                            <div className="mb-3">
                              <button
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
                                aria-label={t(
                                  "navigation:dashboard.a11y.openCollection",
                                  { title: collection.title },
                                )}
                                className="flex w-full min-w-0 items-center justify-between gap-3 text-start"
                              >
                                <span className="min-w-0">
                                  <span className="block truncate text-base font-bold text-text-primary sm:text-lg">
                                    {collection.title}
                                  </span>
                                  <span className="mt-1 flex items-center gap-2">
                                    <span className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                                      {t("navigation:dashboard.sourceCount", {
                                        count: collection.count,
                                        formattedCount: formatter.formatNumber(
                                          collection.count,
                                        ),
                                      })}
                                    </span>
                                    {collection.id === "podcast" ? (
                                      <PodcastHubHints testId="collection-hub-hints-podcast" />
                                    ) : null}
                                  </span>
                                </span>
                                <ForwardChevronIcon className="h-4 w-4 shrink-0 text-text-muted transition ltr:group-hover/collection:translate-x-0.5 rtl:group-hover/collection:-translate-x-0.5" />
                              </button>
                            </div>

                            <div className="relative -mx-5 overflow-hidden px-5 sm:mx-0 sm:px-0">
                              {railScrollState.canScrollBackward ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    pageCollectionRail(collection.id, -1)
                                  }
                                  aria-label={t(
                                    direction === "rtl"
                                      ? "navigation:dashboard.a11y.scrollCollectionRight"
                                      : "navigation:dashboard.a11y.scrollCollectionLeft",
                                    { title: collection.title },
                                  )}
                                  className="absolute start-2 top-[42%] z-10 hidden h-9 w-9 -translate-y-1/2 items-center justify-center rounded-full border border-border-default bg-surface-card/95 text-text-primary shadow-card backdrop-blur-xl transition hover:bg-surface-raised sm:flex"
                                >
                                  <BackChevronIcon className="h-4 w-4" />
                                </button>
                              ) : null}
                              {railScrollState.canScrollForward ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    pageCollectionRail(collection.id, 1)
                                  }
                                  aria-label={t(
                                    direction === "rtl"
                                      ? "navigation:dashboard.a11y.scrollCollectionLeft"
                                      : "navigation:dashboard.a11y.scrollCollectionRight",
                                    { title: collection.title },
                                  )}
                                  className="absolute end-0 top-0 z-10 hidden h-[156px] w-16 items-center justify-end pe-2 text-text-primary transition-opacity hover:opacity-90 sm:flex sm:h-[192px] sm:w-20"
                                >
                                  <span className="flex h-9 w-9 items-center justify-center rounded-full border border-border-default bg-surface-card/95 shadow-card backdrop-blur-xl transition hover:bg-surface-raised">
                                    <ForwardChevronIcon className="h-4 w-4" />
                                  </span>
                                </button>
                              ) : null}
                              {railScrollState.canScrollBackward ? (
                                <button
                                  type="button"
                                  onClick={() => {
                                    if (isAtRailEnd) {
                                      openCollection(collection.id);
                                    }
                                  }}
                                  aria-label={t(
                                    "navigation:dashboard.a11y.enterCollection",
                                    { title: collection.title },
                                  )}
                                  aria-hidden={isAtRailEnd ? undefined : true}
                                  tabIndex={isAtRailEnd ? 0 : -1}
                                  className={`absolute end-0 top-0 z-10 hidden h-[156px] w-16 items-center justify-end bg-[linear-gradient(90deg,transparent_0%,rgb(var(--color-action-primary-bg-rgb)/0.06)_54%,rgb(var(--color-action-primary-bg-rgb)/0.2)_100%)] pe-2 text-text-inverse backdrop-blur-[1px] transition-[opacity,transform] duration-200 ease-out will-change-transform rtl:bg-[linear-gradient(270deg,transparent_0%,rgb(var(--color-action-primary-bg-rgb)/0.06)_54%,rgb(var(--color-action-primary-bg-rgb)/0.2)_100%)] sm:flex sm:h-[192px] sm:w-20 ${
                                    isAtRailEnd
                                      ? "pointer-events-auto translate-x-0 opacity-100"
                                      : "pointer-events-none opacity-0 ltr:translate-x-4 rtl:-translate-x-4"
                                  }`}
                                >
                                  <span className="flex h-10 w-10 items-center justify-center rounded-full border border-action-primary-bg/35 bg-action-primary-bg shadow-card">
                                    <ForwardChevronIcon className="h-4 w-4" />
                                  </span>
                                </button>
                              ) : null}
                              <div
                                ref={(element) =>
                                  registerCollectionRail(collection.id, element)
                                }
                                data-testid={`collection-strip-rail-${collection.id}`}
                                onScroll={(event) =>
                                  updateCollectionRailScrollState(
                                    collection.id,
                                    event.currentTarget,
                                  )
                                }
                                onTouchStart={(event) =>
                                  handleCollectionRailTouchStart(
                                    collection.id,
                                    event,
                                  )
                                }
                                onTouchMove={(event) =>
                                  handleCollectionRailTouchMove(
                                    collection.id,
                                    event,
                                  )
                                }
                                onTouchEnd={() =>
                                  finishCollectionRailPull(collection.id)
                                }
                                onTouchCancel={() => setCollectionPull(null)}
                                className="no-scrollbar flex touch-auto gap-3 overflow-x-auto overscroll-x-contain pb-1 sm:gap-4"
                              >
                                {previews.length > 0 ? (
                                  previews.map((source) => (
                                    <button
                                      key={source.id}
                                      type="button"
                                      onClick={() => openSource(source)}
                                      disabled={source.isProblem}
                                      className="group/source w-[104px] shrink-0 text-start disabled:cursor-not-allowed disabled:opacity-70 sm:w-[128px]"
                                      aria-label={source.title}
                                    >
                                      <CoverCard
                                        item={source}
                                        forceAspectClass="aspect-[2/3]"
                                      />
                                      <p className="mt-2 truncate text-xs font-semibold text-text-primary">
                                        {source.title}
                                      </p>
                                    </button>
                                  ))
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      collection.count > 0
                                        ? openCollection(collection.id)
                                        : openSetupDestination(collection.id)
                                    }
                                    className="flex h-[156px] w-[176px] shrink-0 flex-col justify-between rounded-xl border border-dashed border-border-default bg-surface-card/80 p-3 text-start transition hover:border-action-primary-bg/40 hover:bg-surface-card sm:h-[192px] sm:w-[216px] sm:p-4"
                                    aria-label={
                                      collection.count > 0
                                        ? emptyMeta.browseActionLabel
                                        : emptyMeta.setupActionLabel
                                    }
                                  >
                                    <span>
                                      <span className="block text-xs font-bold text-text-primary sm:text-sm">
                                        {collection.count > 0
                                          ? emptyMeta.browseActionLabel
                                          : emptyMeta.setupActionLabel}
                                      </span>
                                      <span className="mt-2 block text-[11px] leading-4 text-text-muted sm:text-xs sm:leading-5">
                                        {collection.count > 0
                                          ? emptyMeta.browseDescription(
                                              collection.count,
                                            )
                                          : emptyMeta.setupDescription}
                                      </span>
                                    </span>
                                    <span className="text-[11px] font-semibold uppercase tracking-wider text-action-primary-bg">
                                      {collection.count > 0
                                        ? t(
                                            "navigation:dashboard.actions.browse",
                                          )
                                        : t(
                                            "navigation:dashboard.actions.startSetup",
                                          )}
                                    </span>
                                  </button>
                                )}
                              </div>
                              <div
                                aria-hidden="true"
                                data-testid={`collection-pull-affordance-${collection.id}`}
                                data-pull-state={
                                  pullReady ? "ready" : "resting"
                                }
                                className="pointer-events-none absolute end-5 top-[60px] z-10 flex h-10 w-10 -translate-y-1/2 items-center justify-center text-text-muted transition-opacity duration-150 sm:hidden"
                                style={{
                                  opacity: isPullingCollection
                                    ? 0.35 + pullProgress * 0.65
                                    : 0,
                                }}
                              >
                                <span
                                  className={`flex h-9 w-9 items-center justify-center rounded-full bg-[conic-gradient(rgb(var(--color-action-primary-bg-rgb))_calc(var(--pull-progress)*1turn),rgb(var(--color-border-default-rgb)/0.42)_0)] p-[2px] transition-transform duration-150 ${
                                    pullReady ? "scale-110" : "scale-95"
                                  }`}
                                  style={
                                    {
                                      "--pull-progress": String(pullProgress),
                                    } as CSSProperties
                                  }
                                >
                                  <span
                                    className={`flex h-full w-full items-center justify-center rounded-full transition-colors duration-150 ${
                                      pullReady
                                        ? "bg-action-primary-bg text-text-inverse"
                                        : "bg-surface-card/90 text-text-muted"
                                    }`}
                                  >
                                    <ForwardChevronIcon className="h-5 w-5" />
                                  </span>
                                </span>
                              </div>
                            </div>
                          </section>
                        );
                      })}
                    </div>
                  )}
                </section>
              </>
            </main>
          )}

        {view !== "home" && activeCollectionPanel}
      </div>
    </div>
  );
}
