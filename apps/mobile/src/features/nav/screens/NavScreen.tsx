import {
  type ComponentType,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  ActivityIndicator,
  InteractionManager,
  ScrollView,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import { useRouter, useSegments } from "expo-router";
import {
  apiGet,
  authService,
  podcastApi,
  sourcesApi,
  type ItunesSearchResult,
  type PodcastFeed,
  type SourceDiscoverItem,
} from "@lumoralingo/api";
import { useCurrentUser } from "@lumoralingo/store";
import {
  canOpenSentenceStudySourceMode,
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
  useMobileNavDiscoverRailQuery,
  useMobileNavSourcesQuery,
} from "../queries";
import { useRefreshDashboardOnFocus } from "../useRefreshDashboardOnFocus";
import { useNavBackHandler } from "../useNavBackHandler";
import {
  buildRowItems,
  getNoHistoryPrimaryPath,
  interleave,
  isBuiltinLocalSource,
  isNavFullyEmpty,
  isProtectedAssetUrl,
  PODCAST_SOURCE_ENTRY_PATH,
  resolveAssetUrl,
  safeDate,
  safeTitle,
  titleGlyph,
  withAuthNonce,
} from "../../../utils/navHelpers";
import {
  CoverCard,
  MiniCoverStack,
  NoHistoryTaskHero,
  SectionHeader,
} from "../../../components/nav/NavCards";
import { MobileNavBackdrop } from "../../../components/nav/MobileNavBackdrop";
import { DiscoverRailSection } from "../components/DiscoverRailSection";
import { nativeWindFallbacks } from "../../../styles/nativeWindFallbacks";
import { surfaceStyles } from "../../../styles/surfaces";
import { cacheProtectedCover } from "../navCoverCache";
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
} from "../navTypes";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Headphones,
  Play,
  Radio,
  Subtitles,
  Target,
} from "lucide-react-native";

const COLOR_ICON_PRIMARY = "#1b1f24";
const COLOR_ICON_MUTED = "#4b5563";
const COLOR_ICON_SUBTLE = "#6b7280";

export default function NavScreen() {
  const router = useRouter();
  const segments = useSegments();
  const currentUser = useCurrentUser();
  const { width: viewportWidth } = useWindowDimensions();
  const segmentKey = segments.join("/");

  const contentWidth = Math.max(280, viewportWidth - 32);
  const continueCardWidth = Math.min(182, Math.max(150, contentWidth * 0.46));
  const sourceCardWidth = Math.max(120, (contentWidth - 8) / 2);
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
  const failedProtectedCoverUrlsRef = useRef<Set<string>>(new Set());
  const protectedCoverQueuedRef = useRef<Set<string>>(new Set());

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

  useEffect(() => {
    if (!accountCacheScopeKey) {
      setImageAuthToken(null);
      return;
    }

    let mounted = true;
    void (async () => {
      let token = await authService.getAccessToken();
      if (token && (await authService.isTokenExpired())) {
        try {
          await authService.refreshAccessToken();
          token = await authService.getAccessToken();
        } catch {
          token = null;
        }
      }

      if (!mounted) return;
      setImageAuthToken(token);
    })();
    return () => {
      mounted = false;
    };
  }, [accountCacheScopeKey]);

  useEffect(() => {
    failedProtectedCoverUrlsRef.current.clear();
    protectedCoverQueuedRef.current.clear();
  }, [imageAuthToken]);

  const continueQuery = useMobileNavContinueQuery(accountCacheScopeKey);
  const sourcesQuery = useMobileNavSourcesQuery(accountCacheScopeKey);
  const { refetch: refetchContinue } = continueQuery;
  const { refetch: refetchSources } = sourcesQuery;
  const refetchDashboardData = useCallback(() => {
    void refetchContinue();
    void refetchSources();
  }, [refetchContinue, refetchSources]);

  useEffect(() => {
    if (!accountCacheScopeKey) return;

    return subscribeContentProgressChanged((event) => {
      if (event.sourceType !== "podcast") return;
      void refetchContinue();
    });
  }, [accountCacheScopeKey, refetchContinue]);

  useRefreshDashboardOnFocus({
    enabled: Boolean(accountCacheScopeKey),
    refetch: refetchDashboardData,
    onFocus: refreshSourcePreviews,
  });

  const ensureEpubDetail = useCallback(async (bookId: string) => {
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
      const data = (await apiGet(
        `/api/content/units/epub/${encodeURIComponent(bookId)}/with-status`,
      )) as EpubUnitsWithStatusResponse;

      const units = Array.isArray(data.units) ? data.units : [];
      const withActivity = [...units].sort((a, b) => {
        const aTs = Math.max(
          safeDate(a.last_read),
          safeDate(a.last_studied_at),
        );
        const bTs = Math.max(
          safeDate(b.last_read),
          safeDate(b.last_studied_at),
        );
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

  const subscriptions = sourcesQuery.data?.subscriptions ?? [];
  const downloads = sourcesQuery.data?.downloads ?? [];
  const shelfBySubscription = sourcesQuery.data?.shelfBySubscription ?? {};
  const continueRecords = continueQuery.data ?? [];
  const podcastFeeds = sourcesQuery.data?.podcastFeeds ?? [];
  const epubCoverByItemId = sourcesQuery.data?.epubCoverByItemId ?? {};
  const hasSourceData = Boolean(sourcesQuery.data);

  const collectionSources = useMemo<Record<CollectionId, SourceCard[]>>(() => {
    const downloadStatusByItemId = new Map<number, string>();
    for (const item of downloads) {
      if (
        typeof item.item_db_id === "number" &&
        typeof item.status === "string" &&
        item.status.trim()
      ) {
        downloadStatusByItemId.set(item.item_db_id, item.status.trim());
      }
    }

    const readingCandidates = subscriptions
      .filter((sub) => sub.source_type === "reading")
      .flatMap((sub, subIndex) => {
        const isBuiltinLocal = isBuiltinLocalSource(sub.source_id);
        const shelf = (shelfBySubscription[sub.subscription_id] || []).filter(
          (item) => {
            if (isBuiltinLocal) return true;
            const status = downloadStatusByItemId.get(item.item_db_id);
            return status === "completed";
          },
        );
        return shelf.map((item, itemIndex) => {
          const detail = epubDetails[item.item_id];
          const shelfCover =
            typeof (item as { cover_url?: string | null }).cover_url ===
            "string"
              ? resolveAssetUrl(
                  (item as { cover_url?: string | null }).cover_url,
                )
              : undefined;
          return {
            id: `epub:${sub.subscription_id}:${item.item_id}`,
            sourceType: "epub" as const,
            itemId: item.item_id,
            collectionId: "reading" as const,
            title: safeTitle(item.title),
            subtitle: safeTitle(sub.title, "EPUB source"),
            summary:
              item.summary ||
              "Open chapter lists first, then choose reading or sentence study.",
            stat: detail
              ? `${detail.studiedCount}/${Math.max(detail.chapterCount, 1)} active`
              : "Tap to load chapter stats",
            coverGlyph: titleGlyph(item.title),
            coverImage:
              shelfCover || epubCoverByItemId[item.item_id] || undefined,
            toneIndex: subIndex + itemIndex,
            isBuiltinLocal,
          };
        });
      });

    const readingByItemId = new Map<
      string,
      SourceCard & { isBuiltinLocal: boolean }
    >();
    for (const candidate of readingCandidates) {
      const existing = readingByItemId.get(candidate.itemId);
      if (!existing) {
        readingByItemId.set(candidate.itemId, candidate);
        continue;
      }
      const existingScore =
        (existing.coverImage ? 2 : 0) + (existing.isBuiltinLocal ? 1 : 0);
      const candidateScore =
        (candidate.coverImage ? 2 : 0) + (candidate.isBuiltinLocal ? 1 : 0);
      if (candidateScore > existingScore) {
        readingByItemId.set(candidate.itemId, candidate);
      }
    }

    const readingSources = Array.from(readingByItemId.values()).map(
      ({ isBuiltinLocal: _isBuiltinLocal, ...source }) => source,
    );

    const podcastSources = podcastFeeds.map((feed, index) => ({
      id: `podcast:feed:${feed.id}`,
      sourceType: "podcast" as const,
      itemId: String(feed.id),
      collectionId: "podcast" as const,
      title: safeTitle(feed.title, "Podcast"),
      subtitle: "Podcast channel",
      summary:
        feed.description ||
        "Enter the source and pick episodes for normal or intensive practice.",
      stat:
        typeof feed.episode_count === "number"
          ? `${feed.episode_count} episodes`
          : "Subscribed",
      coverGlyph: titleGlyph(feed.title),
      coverImage:
        typeof feed.image_url === "string" && feed.image_url.trim()
          ? resolveAssetUrl(feed.image_url)
          : undefined,
      toneIndex: index + 1,
    }));

    const audiobookSources = subscriptions
      .filter((sub) => sub.source_type === "audiobook")
      .flatMap((sub, subIndex) => {
        const shelf = shelfBySubscription[sub.subscription_id] || [];
        return shelf.map((item, itemIndex) => {
          const shelfCover =
            typeof (item as { cover_url?: string | null }).cover_url ===
            "string"
              ? resolveAssetUrl(
                  (item as { cover_url?: string | null }).cover_url,
                )
              : undefined;
          return {
            id: `audiobook:${sub.subscription_id}:${item.item_id}`,
            sourceType: "audiobook" as const,
            itemId: item.item_id,
            collectionId: "audiobook" as const,
            title: safeTitle(item.title),
            subtitle: safeTitle(sub.title, "Audiobook"),
            summary:
              item.summary ||
              "Use casual listening or timeline subtitle intensive mode.",
            stat: "Ready",
            coverGlyph: titleGlyph(item.title),
            coverImage:
              shelfCover || resolveAssetUrl(sub.cover_url) || undefined,
            toneIndex: subIndex + itemIndex + 2,
          };
        });
      });

    return {
      reading: readingSources,
      podcast: podcastSources,
      audiobook: audiobookSources,
    };
  }, [
    downloads,
    epubCoverByItemId,
    epubDetails,
    podcastFeeds,
    shelfBySubscription,
    subscriptions,
  ]);

  const collections = useMemo(
    () =>
      (Object.keys(COLLECTION_META) as CollectionId[]).map((id) => ({
        id,
        ...COLLECTION_META[id],
        count: collectionSources[id].length,
      })),
    [collectionSources],
  );

  const homePreviewSources = useMemo<Record<CollectionId, SourceCard[]>>(
    () => ({
      reading: pickRandomPreviewSources(collectionSources.reading, 3),
      podcast: pickRandomPreviewSources(collectionSources.podcast, 3),
      audiobook: pickRandomPreviewSources(collectionSources.audiobook, 3),
    }),
    [collectionSources, sourcePreviewRefreshKey],
  );

  const activeCollection =
    activeCollectionId === null
      ? null
      : collections.find((item) => item.id === activeCollectionId) || null;

  const activeSource =
    activeCollectionId && activeSourceId
      ? collectionSources[activeCollectionId].find(
          (item) => item.id === activeSourceId,
        ) || null
      : null;

  useEffect(() => {
    if (view === "source" && activeSource?.sourceType === "epub") {
      void ensureEpubDetail(activeSource.itemId);
    }
  }, [activeSource, ensureEpubDetail, view]);

  const continueItems = useMemo<ContinueItem[]>(() => {
    return continueRecords.map((record) => {
      let icon: ComponentType<{ size?: number; color?: string }> = Target;
      if (record.mode === "podcast_normal") icon = Radio;
      else if (record.mode === "podcast_intensive") icon = Subtitles;
      else if (record.mode === "audiobook_timeline") icon = Subtitles;
      else if (record.mode === "audiobook_casual") icon = Headphones;
      else if (record.mode === "reading") icon = BookOpen;

      const typeLabel =
        record.source_type === "epub"
          ? "Reading"
          : record.source_type === "podcast"
            ? "Podcast"
            : "Audiobook";

      const modeBadge =
        record.mode === "sentence_study"
          ? "Sentence"
          : record.mode === "podcast_intensive"
            ? "Intensive"
            : record.mode === "audiobook_timeline"
              ? "Timeline"
              : record.mode === "audiobook_casual"
                ? "Casual"
                : undefined;

      let chapterBadge: string | undefined;
      if (
        record.source_type === "epub" &&
        typeof record.source_id === "string"
      ) {
        const parts = record.source_id.split(":");
        if (parts.length >= 3) {
          const rawIndex = Number(parts[2]);
          if (Number.isFinite(rawIndex) && rawIndex >= 0) {
            chapterBadge = `Ch ${Math.floor(rawIndex) + 1}`;
          }
        }
      }

      let subtitle = safeTitle(record.subtitle, "Continue learning");
      if (
        record.source_type === "epub" &&
        typeof record.subtitle === "string"
      ) {
        const chapterTitleMatch = record.subtitle.match(
          /Chapter\s+\d+:\s*(.+)$/,
        );
        if (chapterTitleMatch?.[1]) {
          subtitle = chapterTitleMatch[1].trim();
        }
      }

      return {
        id: record.id,
        title: safeTitle(record.title),
        type: typeLabel,
        subtitle,
        modeBadge,
        chapterBadge,
        ...(typeof record.progress_percent === "number"
          ? {
              progress: Math.max(
                0,
                Math.min(100, record.progress_percent),
              ),
            }
          : {}),
        coverGlyph: titleGlyph(record.title),
        coverImage: resolveAssetUrl(record.cover_image_url) || undefined,
        path: record.path,
        icon,
        sourceCollectionId: record.source_collection_id,
        sourceId: record.source_card_id,
      };
    });
  }, [continueRecords]);

  const isHomeFullyEmpty =
    hasSourceData &&
    isNavFullyEmpty({
      continueItemsCount: continueItems.length,
      collectionCounts: {
        reading: collectionSources.reading.length,
        podcast: collectionSources.podcast.length,
        audiobook: collectionSources.audiobook.length,
      },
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
      !sourcesQuery.isLoading &&
      !sourcesQuery.error &&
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

  const discoverMarqueeItems = useMemo<DiscoverMarqueeItem[]>(() => {
    const reading: DiscoverMarqueeItem[] = (
      discoverRail?.readingSources || []
    ).map((item) => {
      const key = `discover:${item.source_id}`;
      return {
        key,
        sourceType: "reading" as const,
        title: safeTitle(item.title),
        subtitle: "Reading source",
        summary:
          item.summary || "Pick a source and start immersive reading sessions.",
        coverImage: resolveAssetUrl(item.cover_url) || undefined,
        meta: item.supports?.slice(0, 2).join(" · ") || "Reading",
        supports: item.supports,
        isSubscribed:
          subscribedDiscoverSourceIds.has(item.source_id) ||
          Boolean(subscribedNow[key]),
        payload: {
          kind: "discover" as const,
          item,
        },
      };
    });

    const audiobook: DiscoverMarqueeItem[] = (
      discoverRail?.audiobookSources || []
    ).map((item) => {
      const key = `discover:${item.source_id}`;
      return {
        key,
        sourceType: "audiobook" as const,
        title: safeTitle(item.title),
        subtitle: "Audiobook source",
        summary:
          item.summary ||
          "Narrated books with timeline subtitle study when available.",
        coverImage: resolveAssetUrl(item.cover_url) || undefined,
        meta: item.supports?.slice(0, 2).join(" · ") || "Audiobook",
        supports: item.supports,
        isSubscribed:
          subscribedDiscoverSourceIds.has(item.source_id) ||
          Boolean(subscribedNow[key]),
        payload: {
          kind: "discover" as const,
          item,
        },
      };
    });

    const podcasts: DiscoverMarqueeItem[] = (
      discoverRail?.podcastSources || []
    ).map((item, index) => {
      const key = `podcast:${item.itunes_id || item.title || index}`;
      return {
        key,
        sourceType: "podcast" as const,
        title: safeTitle(item.title, "Podcast"),
        subtitle: safeTitle(item.author, "Podcast channel"),
        summary: item.genre
          ? `Trending in ${item.genre}.`
          : "Popular podcasts to kick off listening practice.",
        coverImage: resolveAssetUrl(item.artwork_url) || undefined,
        meta:
          typeof item.episode_count === "number" && item.episode_count > 0
            ? `${item.episode_count} episodes`
            : "Trending",
        isSubscribed:
          Boolean(item.is_subscribed) || Boolean(subscribedNow[key]),
        payload: {
          kind: "podcast" as const,
          item,
        },
      };
    });

    return interleave([reading, podcasts, audiobook]);
  }, [
    discoverRail?.audiobookSources,
    discoverRail?.podcastSources,
    discoverRail?.readingSources,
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

    for (const group of Object.values(collectionSources)) {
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
  }, [collectionSources, continueItems, discoverMarqueeItems]);

  useEffect(() => {
    if (!accountCacheScopeKey || !imageAuthToken || protectedCoverUrls.length === 0) {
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
        const batch: Record<string, string> = {};
        for (const url of pending) {
          if (cancelled) break;
          const localUri = await cacheProtectedCover(
            url,
            imageAuthToken,
            accountCacheScopeKey,
          );
          if (!localUri) {
            failedProtectedCoverUrlsRef.current.add(url);
            continue;
          }
          completed.add(url);
          batch[url] = localUri;
        }
        if (cancelled || Object.keys(batch).length === 0) return;
        // Single batched state update instead of N individual updates
        setProtectedCoverUriMap((prev) => {
          const next = { ...prev, ...batch };
          // Skip update if nothing actually changed
          if (Object.keys(next).length === Object.keys(prev).length) {
            const allSame = Object.entries(batch).every(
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
      return protectedCoverUriMap[withAuthNonce(uri)];
    },
    [protectedCoverUriMap],
  );

  const openPath = useCallback(
    (path: string, origin?: string) => {
      const mobilePath = mapBackendRouteToMobile(path);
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
      router.push(mobilePath as never);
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

  const openSource = (source: SourceCard) => {
    if (source.sourceType === "podcast") {
      openPath(PODCAST_SOURCE_ENTRY_PATH, "source_card");
      return;
    }

    setActiveCollectionId(source.collectionId);
    setActiveSourceId(source.id);
    setView("source");

    if (source.sourceType === "epub") {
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
  };

  const openSourceFromContinue = (item: ContinueItem) => {
    if (!item.sourceCollectionId || !item.sourceId) return;
    const sourceList = collectionSources[item.sourceCollectionId];

    let source = sourceList.find((candidate) => candidate.id === item.sourceId);

    if (!source && item.sourceId.startsWith("epub:")) {
      const legacyItemId = item.sourceId.slice("epub:".length);
      source = sourceList.find(
        (candidate) =>
          candidate.sourceType === "epub" && candidate.itemId === legacyItemId,
      );
    }

    if (!source && item.sourceId.startsWith("audiobook:")) {
      const legacyItemId = item.sourceId.slice("audiobook:".length);
      source = sourceList.find(
        (candidate) =>
          candidate.sourceType === "audiobook" &&
          candidate.itemId === legacyItemId,
      );
    }

    if (source) {
      openSource(source);
    }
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
      await sourcesQuery.refetch();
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
      await sourcesQuery.refetch();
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
    if (!activeSource) return [];

    if (activeSource.sourceType === "epub") {
      const detail = epubDetails[activeSource.itemId];
      const canOpenSentenceStudy = canOpenSentenceStudySourceMode(detail);
      return [
        {
          id: "reading",
          title: "Immersive Reading",
          description: "Open the chapter list, then enter reading mode.",
          path: `/reading?book_id=${encodeURIComponent(activeSource.itemId)}`,
          icon: BookOpen,
        },
        ...(canOpenSentenceStudy
          ? [
              {
                id: "sentence-study",
                title: "Sentence Mastery",
                description: "Open chapter list and study sentence by sentence.",
                path: `/sentence-study?book_id=${encodeURIComponent(activeSource.itemId)}`,
                icon: Target,
              },
            ]
          : []),
        ...(detail?.resumeStudySourceId
          ? [
              {
                id: "resume-last",
                title: "Resume Last Chapter",
                description: "Jump directly to your latest studied chapter.",
                path: `/sentence-study?source_id=${encodeURIComponent(detail.resumeStudySourceId)}`,
                icon: Play,
              },
            ]
          : []),
      ];
    }

    if (activeSource.sourceType === "podcast") {
      return [
        {
          id: "channel-feed",
          title: "Channel Feed",
          description: "Enter the source channel and pick episodes.",
          path: `/podcast/feed/${activeSource.itemId}`,
          icon: Radio,
        },
        {
          id: "intensive-listening",
          title: "Interactive Transcript",
          description: "Use intensive listening with transcript workflow.",
          path: `/podcast/feed/${activeSource.itemId}`,
          icon: Subtitles,
        },
      ];
    }

    return [
      {
        id: "audiobook-player",
        title: "Casual Listening",
        description: "Open audiobook playback by chapter.",
        path: `/audiobook/${encodeURIComponent(activeSource.itemId)}`,
        icon: Headphones,
      },
      {
        id: "timeline-study",
        title: "Timeline Subtitle Study",
        description: "Open timeline intensive subtitle player.",
        path: `/player/audiobook/${encodeURIComponent(activeSource.itemId)}`,
        icon: Subtitles,
      },
    ];
  }, [activeSource, epubDetails]);

  const loading =
    !accountCacheScopeKey || (continueQuery.isLoading && !continueQuery.data);
  const error = !continueQuery.data ? continueQuery.error : null;
  const sourcesLoading =
    Boolean(accountCacheScopeKey) && sourcesQuery.isLoading && !sourcesQuery.data;
  const sourcesError = !sourcesQuery.data ? sourcesQuery.error : null;

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-bg-base"
      style={surfaceStyles.page}
    >
      <MobileNavBackdrop />

      <ScrollView
        className="relative flex-1 px-5 pt-7"
        style={surfaceStyles.pageBackground}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 120 }}
      >
        {loading ? (
          <View
            className="bg-bg-surface border border-border-default rounded-2xl p-6 mt-2 flex-row items-center justify-center"
            style={nativeWindFallbacks.borderDefault}
          >
            <ActivityIndicator size="small" color={COLOR_ICON_PRIMARY} />
            <Text className="text-text-muted text-xs ml-3">
              Loading dashboard...
            </Text>
          </View>
        ) : error ? (
          <View
            className="bg-bg-surface border border-border-default rounded-2xl p-4 mt-2"
            style={nativeWindFallbacks.borderDefault}
          >
            <Text className="text-text-primary font-semibold">
              Dashboard unavailable
            </Text>
            <Text className="text-text-muted text-xs mt-1 leading-5">
              {error instanceof Error ? error.message : "Please retry."}
            </Text>
            <TouchableOpacity
              className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-bg-elevated"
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
            ) : (
              <>
                <View className="mb-5 mt-3">
                  <View
                    className="self-start rounded-full border border-border-default bg-bg-elevated px-3 py-1"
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
                            onPress={() => {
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
                              openPath(item.path, "continue_card");
                            }}
                          >
                            <CoverCard
                              title={item.title}
                              subtitle={item.subtitle}
                              coverGlyph={item.coverGlyph}
                              coverImage={resolveRenderCoverUri(
                                item.coverImage,
                              )}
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
                                className="self-start rounded-full border border-border-default bg-bg-elevated px-2.5 py-1 flex-row items-center"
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

                <SectionHeader
                  title="Explore Collections"
                  subtitle="Choose a source domain before selecting one source"
                  rightLabel={`${collections.length} collections`}
                />

                {sourcesLoading ? (
                  <View
                    className="bg-bg-surface border border-border-default rounded-2xl p-4 flex-row items-center"
                    style={nativeWindFallbacks.borderDefault}
                  >
                    <ActivityIndicator size="small" color={COLOR_ICON_PRIMARY} />
                    <Text className="text-text-muted text-xs ml-3">
                      Loading sources in the background...
                    </Text>
                  </View>
                ) : sourcesError ? (
                  <View
                    className="bg-bg-surface border border-border-default rounded-2xl p-4"
                    style={nativeWindFallbacks.borderDefault}
                  >
                    <Text className="text-text-primary font-semibold">
                      Sources unavailable
                    </Text>
                    <Text className="text-text-muted text-xs mt-1 leading-5">
                      {sourcesError instanceof Error
                        ? sourcesError.message
                        : "Please retry."}
                    </Text>
                    <TouchableOpacity
                      className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-bg-elevated"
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
                              sources={sourceList.slice(0, 3).map((source) => ({
                                ...source,
                                coverImage: resolveRenderCoverUri(
                                  source.coverImage,
                                ),
                              }))}
                              fallbackGlyph={titleGlyph(collection.title)}
                            />
                          </View>
                        </TouchableOpacity>
                      );
                    })}
                  </View>
                )}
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
            <TouchableOpacity
              className="mt-3 mb-5 self-start px-3 py-2 rounded-full border border-border-default bg-bg-surface flex-row items-center"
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

            {collectionSources[activeCollectionId].length === 0 ? (
              <View
                className="bg-bg-surface border border-border-default rounded-2xl p-4 mt-4"
                style={nativeWindFallbacks.borderDefault}
              >
                <Text className="text-text-primary font-semibold">
                  No sources yet
                </Text>
                <Text className="text-text-muted text-xs mt-1 leading-5">
                  Open Sources to subscribe or download this collection.
                </Text>
                <TouchableOpacity
                  className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-bg-elevated"
                  style={nativeWindFallbacks.borderDefault}
                  onPress={() =>
                    openPath("/sources?tab=library", "collection_empty")
                  }
                >
                  <Text className="text-text-secondary text-[11px] font-bold uppercase">
                    Open Sources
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
                    <TouchableOpacity onPress={() => openSource(source)}>
                      <CoverCard
                        title={source.title}
                        subtitle={source.subtitle}
                        coverGlyph={source.coverGlyph}
                        coverImage={resolveRenderCoverUri(source.coverImage)}
                        toneIndex={source.toneIndex}
                        typeLabel={
                          source.sourceType === "epub"
                            ? "EPUB"
                            : source.sourceType.toUpperCase()
                        }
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
                  </View>
                ))}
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
              className="mt-3 mb-5 self-start px-3 py-2 rounded-full border border-border-default bg-bg-surface flex-row items-center"
              style={nativeWindFallbacks.borderDefault}
              onPress={goBack}
            >
              <ArrowLeft size={14} color={COLOR_ICON_MUTED} />
              <Text className="text-text-secondary text-xs font-bold uppercase ml-1.5">
                Back to Sources
              </Text>
            </TouchableOpacity>

            <View
              className="bg-bg-surface border border-border-default rounded-2xl p-4 mb-6"
              style={nativeWindFallbacks.borderDefault}
            >
              <View className="w-[108px] self-center">
                <CoverCard
                  title={activeSource.title}
                  subtitle={activeSource.subtitle}
                  coverGlyph={activeSource.coverGlyph}
                  coverImage={resolveRenderCoverUri(activeSource.coverImage)}
                  toneIndex={activeSource.toneIndex}
                  typeLabel={
                    activeSource.sourceType === "epub"
                      ? "EPUB"
                      : activeSource.sourceType.toUpperCase()
                  }
                  showBorder={false}
                />
              </View>

              <View className="mt-4">
                <View
                  className="self-start rounded-full border border-border-default bg-bg-elevated px-2.5 py-1"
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
                      className="bg-bg-surface border border-border-default rounded-2xl px-4 py-4"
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
                      <View className="w-9 h-9 rounded-full bg-bg-elevated items-center justify-center mb-3">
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
    </SafeAreaView>
  );
}
