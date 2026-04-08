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
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Headphones,
  Loader2,
  Play,
  Radio,
  Subtitles,
  Target,
  TextSelect,
} from "lucide-react";

import {
  getContinueItems,
  getDiscoverSources,
  getDownloads,
  getEpubCatalog,
  getEpubUnitsWithStatus,
  getPodcastFeeds,
  getSubscriptionShelf,
  getSubscriptions,
} from "../api/navDashboard";
import * as podcastApi from "../api/podcast";
import AppTopNav from "../components/layout/AppTopNav";
import { APP_TOP_NAV_TABS } from "../components/layout/appTopNavConfig";
import MarqueeDiscoverRail, {
  type MarqueePodcastItem,
  type MarqueeSubscribePayload,
} from "../components/nav/MarqueeDiscoverRail";
import NavNoHistoryTaskHero from "../components/nav/NavNoHistoryTaskHero";
import { resolveApiUrl } from "../utils/backendEndpoint";
import { getNoHistoryPrimaryPath } from "../utils/navNoHistoryRouting";
import { isNavFullyEmpty } from "../utils/navEmptyState";

type DashboardView = "home" | "collection" | "source";
type CollectionId = "reading" | "podcast" | "audiobook";
type SourceType = "epub" | "podcast" | "audiobook";

type SubscriptionSourceType = "reading" | "podcast" | "audiobook";

interface SubscriptionItem {
  subscription_id: number;
  source_id: string;
  source_type: SubscriptionSourceType;
  title: string;
  cover_url?: string | null;
  summary?: string | null;
}

interface ShelfItem {
  item_db_id: number;
  item_id: string;
  title: string;
  cover_url?: string | null;
  summary?: string | null;
}

interface DownloadItem {
  item_db_id: number;
  status: string;
}

interface EpubCatalogItem {
  id?: string;
  filename?: string;
  thumbnail_url?: string | null;
}

interface UnitItem {
  source_id: string;
  status?: "new" | "read" | "in_progress" | "completed";
  last_read?: string;
  last_studied_at?: string;
}

interface PodcastFeedItem {
  id: number;
  title?: string;
  image_url?: string | null;
  description?: string | null;
  episode_count?: number;
}

interface PodcastTrendingRaw {
  itunes_id: number;
  title?: string;
  author?: string;
  genre?: string;
  episode_count: number;
  rss_url?: string;
  artwork_url?: string;
  is_subscribed?: boolean;
}

interface ContinueApiItem {
  id: string;
  source_type: "epub" | "podcast" | "audiobook";
  content_id: string;
  source_id?: string;
  mode:
    | "reading"
    | "sentence_study"
    | "podcast_normal"
    | "podcast_intensive"
    | "audiobook_casual"
    | "audiobook_timeline";
  title: string;
  subtitle?: string;
  cover_image_url?: string | null;
  progress_percent?: number | null;
  updated_at?: string | null;
  path: string;
  source_collection_id?: CollectionId;
  source_card_id?: string;
}

interface SourceCard {
  id: string;
  sourceType: SourceType;
  itemId: string;
  collectionId: CollectionId;
  title: string;
  subtitle: string;
  summary: string;
  stat: string;
  coverGlyph: string;
  coverTone: string;
  coverImage?: string;
}

interface ContinueItem {
  id: string;
  title: string;
  type: string;
  subtitle: string;
  modeBadge?: string;
  chapterBadge?: string;
  progress?: number;
  coverGlyph: string;
  coverTone: string;
  coverImage?: string;
  actionText: string;
  path: string;
  icon: ComponentType<{ className?: string }>;
  sourceCollectionId?: CollectionId;
  sourceId?: string;
}

interface LearningMode {
  id: string;
  title: string;
  description: string;
  path: string;
  icon: ComponentType<{ className?: string }>;
}

interface EpubDetail {
  loading: boolean;
  resumeSourceId: string | null;
  chapterCount: number;
  studiedCount: number;
}

const PODCAST_SOURCE_ENTRY_PATH = "/podcast?from=nav&collection=podcast";
const SHELF_CACHE_TTL_MS = 5 * 60 * 1000;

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
};

const colorTones = [
  "from-accent-primary/20 via-accent-secondary/20 to-semantic-info/20",
  "from-semantic-warning/25 via-accent-primary/12 to-semantic-info/20",
  "from-semantic-success/25 via-accent-primary/10 to-accent-secondary/18",
  "from-semantic-info/24 via-accent-secondary/16 to-accent-primary/15",
  "from-accent-secondary/24 via-accent-primary/14 to-semantic-warning/16",
];

const safeDate = (value?: string) => {
  if (!value) return 0;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : 0;
};

const safeTitle = (value: unknown, fallback = "Untitled") => {
  if (typeof value !== "string") return fallback;
  const trimmed = value.trim();
  return trimmed || fallback;
};

const ACCESS_TOKEN_STORAGE_KEY = "access_token";

const getStoredAccessToken = (): string => {
  if (typeof window === "undefined") {
    return "";
  }
  try {
    return window.localStorage.getItem(ACCESS_TOKEN_STORAGE_KEY)?.trim() || "";
  } catch {
    return "";
  }
};

const appendAssetAccessToken = (url: string): string => {
  const token = getStoredAccessToken();
  if (!token) {
    return url;
  }

  try {
    const parsed = new URL(url);
    if (!parsed.pathname.endsWith("/api/content/asset")) {
      return url;
    }
    if (
      parsed.searchParams.has("token") ||
      parsed.searchParams.has("access_token")
    ) {
      return parsed.toString();
    }
    parsed.searchParams.set("token", token);
    return parsed.toString();
  } catch {
    return url;
  }
};

const normalizeBase64Payload = (payload: string): string => {
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = normalized.length % 4;
  if (remainder === 0) {
    return normalized;
  }
  return `${normalized}${"=".repeat(4 - remainder)}`;
};

const inferBase64ImageMime = (base64: string): string => {
  if (base64.startsWith("iVBORw0KGgo")) return "image/png";
  if (base64.startsWith("/9j/")) return "image/jpeg";
  if (base64.startsWith("R0lGOD")) return "image/gif";
  if (base64.startsWith("UklGR")) return "image/webp";
  if (base64.startsWith("PHN2Zy")) return "image/svg+xml";
  return "image/jpeg";
};

const toBase64DataUrl = (value: string): string | undefined => {
  const compact = value.replace(/\s+/g, "");
  if (!compact) {
    return undefined;
  }

  if (/^data:/i.test(compact)) {
    const commaIndex = compact.indexOf(",");
    if (commaIndex <= 0) {
      return compact;
    }
    const header = compact.slice(0, commaIndex + 1);
    const payload = compact.slice(commaIndex + 1);
    if (/;base64,$/i.test(header) && payload) {
      return `${header}${normalizeBase64Payload(payload)}`;
    }
    return compact;
  }

  if (/^image\/[\w.+-]+;base64,/i.test(compact)) {
    const commaIndex = compact.indexOf(",");
    const header = compact.slice(0, commaIndex + 1);
    const payload = compact.slice(commaIndex + 1);
    if (!payload) {
      return undefined;
    }
    return `data:${header}${normalizeBase64Payload(payload)}`;
  }

  const rawPayload = compact.replace(/^base64[:,]?/i, "");
  if (rawPayload.length < 16) {
    return undefined;
  }
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(rawPayload)) {
    return undefined;
  }

  const normalized = normalizeBase64Payload(rawPayload);

  return `data:${inferBase64ImageMime(normalized)};base64,${normalized}`;
};

const resolveCoverImageUrl = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^(data:|blob:)/i.test(trimmed)) {
    return trimmed;
  }
  const base64Url = toBase64DataUrl(trimmed);
  if (base64Url) {
    return base64Url;
  }
  return appendAssetAccessToken(resolveApiUrl(trimmed));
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

const titleGlyph = (value: unknown) => {
  const trimmed = safeTitle(value, "EN");
  if (!trimmed) return "EN";
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 1) {
    return parts[0].slice(0, 2).toUpperCase();
  }
  return `${parts[0][0] || "E"}${parts[1][0] || "N"}`.toUpperCase();
};

const withTone = (index: number) => colorTones[index % colorTones.length];

const isAudiobookItem = (item: ContinueItem | SourceCard) => {
  if ("sourceType" in item) {
    return item.sourceType === "audiobook";
  }
  return item.type.toLowerCase() === "audiobook";
};

const backButtonClass =
  "inline-flex items-center gap-2 rounded-full border border-border bg-bg-surface px-4 py-2 text-sm font-semibold text-text-primary shadow-lg backdrop-blur-xl transition hover:bg-bg-elevated";

const elevatedCardClass =
  "rounded-2xl border border-border bg-bg-surface/95 shadow-xl backdrop-blur-xl";

const CoverCard = ({
  item,
  forceAspectClass,
}: {
  item: ContinueItem | SourceCard;
  forceAspectClass?: string;
}) => {
  const isPodcast =
    ("type" in item && item.type === "Podcast") ||
    ("sourceType" in item && item.sourceType === "podcast");
  const label = "type" in item ? item.type : item.sourceType.toUpperCase();
  const modeBadge = "modeBadge" in item ? item.modeBadge : undefined;
  const chapterBadge = "chapterBadge" in item ? item.chapterBadge : undefined;
  const coverImage = item.coverImage;
  const isAudiobook = isAudiobookItem(item);
  const useAudiobookMockCover = !coverImage && isAudiobook;
  const itemTitle = safeTitle(item.title);
  const itemSubtitle = safeTitle(item.subtitle, "Learning source");
  const aspectClass =
    forceAspectClass || (isPodcast ? "aspect-square" : "aspect-[2/3]");

  return (
    <div
      className={`relative w-full ${aspectClass} overflow-hidden rounded-xl border border-border-default bg-gradient-to-br ${item.coverTone} shadow-sm transition-all duration-300 group-hover:-translate-y-1 group-hover:shadow-lg`}
    >
      {coverImage ? (
        <div
          className="absolute inset-0 bg-cover bg-center"
          style={{
            backgroundImage: `url("${coverImage.replaceAll('"', "%22")}")`,
          }}
        />
      ) : useAudiobookMockCover ? (
        <>
          <div className="absolute inset-0 bg-[linear-gradient(145deg,rgb(var(--color-semantic-warning-rgb)/0.26)_0%,rgb(var(--color-bg-surface-rgb)/0.94)_42%,rgb(var(--color-accent-primary-rgb)/0.22)_100%)]" />
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_24%_16%,rgb(var(--color-bg-surface-rgb)/0.34),transparent_44%),linear-gradient(180deg,rgb(var(--color-semantic-warning-rgb)/0.15)_0%,rgb(var(--color-bg-surface-rgb)/0.01)_46%,rgb(var(--color-accent-primary-rgb)/0.13)_100%)]" />
          <div className="absolute inset-x-[11%] top-[17%] bottom-[13%] flex flex-col items-center justify-center overflow-hidden text-center">
            <div className="w-full max-w-full">
              <p className="line-clamp-3 break-words [overflow-wrap:anywhere] font-serif text-[14px] font-semibold leading-[1.2] tracking-[0.02em] text-text-primary drop-shadow-[0_1px_0_rgb(var(--color-bg-surface-rgb)/0.3)]">
                {itemTitle}
              </p>
              <p className="mt-2 line-clamp-1 break-words [overflow-wrap:anywhere] text-[8px] font-medium uppercase tracking-[0.14em] text-text-secondary/90">
                {itemSubtitle}
              </p>
            </div>
          </div>
        </>
      ) : (
        <>
          <div className="absolute inset-0 bg-[radial-gradient(circle_at_18%_14%,rgb(var(--color-bg-surface-rgb)/0.52),transparent_45%),radial-gradient(circle_at_82%_82%,rgb(var(--color-bg-surface-rgb)/0.32),transparent_42%)]" />
          <div className="absolute inset-x-2 top-8 rounded-lg border border-border-default/55 bg-bg-surface/82 p-2.5 backdrop-blur-sm">
            <p className="line-clamp-2 text-[11px] font-bold leading-tight text-text-primary">
              {itemTitle}
            </p>
            <p className="mt-1 line-clamp-1 text-[9px] font-medium uppercase tracking-wide text-text-muted">
              {itemSubtitle}
            </p>
          </div>
        </>
      )}
      <div className="absolute inset-0 bg-gradient-to-t from-bg-overlay/35 via-transparent to-bg-elevated/35" />
      <div className="absolute inset-x-2 top-2 flex items-start justify-between gap-2">
        <div className="inline-flex items-center rounded-full border border-border-default bg-bg-surface/95 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-primary">
          {label}
        </div>
        {modeBadge || chapterBadge ? (
          <div className="flex flex-wrap items-center justify-end gap-1">
            {modeBadge ? (
              <span className="inline-flex items-center rounded-full border border-border-default/70 bg-bg-overlay/70 px-2 py-0.5 text-[9px] font-semibold tracking-wide text-text-inverse backdrop-blur-sm">
                {modeBadge}
              </span>
            ) : null}
            {chapterBadge ? (
              <span className="inline-flex items-center rounded-full border border-border-default/70 bg-bg-overlay/70 px-2 py-0.5 text-[9px] font-semibold tracking-wide text-text-inverse backdrop-blur-sm">
                {chapterBadge}
              </span>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="absolute inset-x-3 bottom-3 flex items-end justify-between text-text-inverse">
        <span className="text-2xl font-bold tracking-tight">
          {item.coverGlyph}
        </span>
        {"progress" in item ? (
          <span className="rounded-full bg-accent-primary/35 px-2 py-1 text-[10px] font-semibold backdrop-blur-sm">
            {item.progress}%
          </span>
        ) : null}
      </div>
      {"progress" in item ? (
        <div className="absolute bottom-0 left-0 h-1.5 w-full bg-bg-elevated/70">
          <div
            className="h-full bg-accent-primary"
            style={{ width: `${item.progress}%` }}
          />
        </div>
      ) : null}
    </div>
  );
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

  const [loading, setLoading] = useState(true);
  const [shelfLoading, setShelfLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [subscriptions, setSubscriptions] = useState<SubscriptionItem[]>([]);
  const [podcastFeeds, setPodcastFeeds] = useState<PodcastFeedItem[]>([]);
  const [shelfBySubscription, setShelfBySubscription] = useState<
    Record<number, ShelfItem[]>
  >({});
  const [downloads, setDownloads] = useState<DownloadItem[]>([]);
  const [epubCoverByItemId, setEpubCoverByItemId] = useState<
    Record<string, string>
  >({});
  const [continueRecords, setContinueRecords] = useState<ContinueApiItem[]>([]);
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
  const shelfRequestVersionRef = useRef(0);

  const [epubDetails, setEpubDetails] = useState<Record<string, EpubDetail>>(
    {},
  );

  const loadShelfForSubscriptions = useCallback(
    async (
      subItems: SubscriptionItem[],
      options?: { skipNetworkWhenFresh?: boolean },
    ) => {
      if (subItems.length === 0) {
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
      const shouldSkipNetwork =
        cacheStillFresh && options?.skipNetworkWhenFresh === true;

      if (cacheStillFresh) {
        const cached: Record<number, ShelfItem[]> = {};
        for (const sub of subItems) {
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
          subItems.map(async (sub) => {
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

        const readingRemoteSubs = subItems.filter(
          (sub) =>
            sub.source_type === "reading" &&
            !sub.source_id.startsWith("builtin:"),
        );
        if (readingRemoteSubs.length > 0) {
          void (async () => {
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
    async (options?: { silent?: boolean; forceShelf?: boolean }) => {
      const silent = options?.silent === true;
      const forceShelf = options?.forceShelf === true;
      if (!silent) {
        setLoading(true);
      }
      setError(null);
      try {
        const [
          subscriptionResp,
          downloadResp,
          catalogResp,
          continueResp,
          podcastFeedResp,
        ] = (await Promise.all([
          getSubscriptions(),
          getDownloads(),
          getEpubCatalog(),
          getContinueItems(),
          getPodcastFeeds().catch(() => ({ items: [] })),
        ])) as [
          { items?: SubscriptionItem[] },
          { items?: DownloadItem[] },
          { items?: EpubCatalogItem[] },
          { items?: ContinueApiItem[] },
          PodcastFeedItem[] | { items?: PodcastFeedItem[] },
        ];

        const subItems = Array.isArray(subscriptionResp?.items)
          ? subscriptionResp.items
          : [];
        setSubscriptions(subItems);
        setDownloads(
          Array.isArray(downloadResp?.items) ? downloadResp.items : [],
        );

        const coverMap: Record<string, string> = {};
        const catalogItems = Array.isArray(catalogResp?.items)
          ? catalogResp.items
          : [];
        for (const item of catalogItems) {
          if (!item || typeof item !== "object") continue;
          const key =
            typeof item.filename === "string" && item.filename.trim()
              ? item.filename.trim()
              : typeof item.id === "string" && item.id.trim()
                ? item.id.trim()
                : "";
          const thumb = resolveCoverImageUrl(item.thumbnail_url) || "";
          if (key && thumb) {
            coverMap[key] = thumb;
          }
        }
        setEpubCoverByItemId(coverMap);

        setContinueRecords(
          Array.isArray(continueResp?.items) ? continueResp.items : [],
        );
        const podcastItems = Array.isArray(podcastFeedResp)
          ? podcastFeedResp
          : Array.isArray(podcastFeedResp?.items)
            ? podcastFeedResp.items
            : [];
        setPodcastFeeds(podcastItems);

        void loadShelfForSubscriptions(subItems, {
          skipNetworkWhenFresh: !forceShelf,
        });
      } catch (e: unknown) {
        setError(e instanceof Error ? e.message : "Failed to load dashboard");
      } finally {
        if (!silent) {
          setLoading(false);
        }
      }
    },
    [loadShelfForSubscriptions],
  );

  useEffect(() => {
    void loadDashboard();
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
  }, [searchParams]);

  useEffect(() => {
    if (
      (view === "collection" || view === "source") &&
      activeCollectionId === "podcast"
    ) {
      navigate(PODCAST_SOURCE_ENTRY_PATH);
    }
  }, [activeCollectionId, navigate, view]);

  const ensureEpubDetail = useCallback(async (bookId: string) => {
    setEpubDetails((prev) => {
      if (prev[bookId]) return prev;
      return {
        ...prev,
        [bookId]: {
          loading: true,
          resumeSourceId: null,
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
      const studiedCount = units.filter(
        (unit) => unit.status === "in_progress" || unit.status === "completed",
      ).length;

      setEpubDetails((prev) => ({
        ...prev,
        [bookId]: {
          loading: false,
          resumeSourceId,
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
          chapterCount: 0,
          studiedCount: 0,
        },
      }));
    }
  }, []);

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
        const isBuiltinLocal = sub.source_id.startsWith("builtin:");
        const shelf = (shelfBySubscription[sub.subscription_id] || []).filter(
          (item) => {
            if (isBuiltinLocal) return true;
            const status = downloadStatusByItemId.get(item.item_db_id);
            return status === "completed";
          },
        );
        return shelf.map((item, itemIndex) => {
          const itemId = item.item_id;
          const detail = epubDetails[itemId];
          return {
            id: `epub:${sub.subscription_id}:${itemId}`,
            sourceType: "epub" as const,
            itemId,
            collectionId: "reading" as const,
            title: safeTitle(item.title),
            subtitle: safeTitle(sub.title, "EPUB source"),
            summary:
              item.summary ||
              "可在书内按章节选择文章，支持 Reading 与 Sentence Study。",
            stat: detail
              ? `${detail.studiedCount}/${Math.max(detail.chapterCount, 1)} active`
              : "Tap to load chapter stats",
            coverGlyph: titleGlyph(item.title),
            coverTone: withTone(subIndex + itemIndex),
            coverImage:
              resolveCoverImageUrl(item.cover_url) ||
              epubCoverByItemId[itemId] ||
              undefined,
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
      summary: feed.description || "进入来源后选择剧集，精听模式支持转录字幕。",
      stat:
        typeof feed.episode_count === "number"
          ? `${feed.episode_count} episodes`
          : "Subscribed",
      coverGlyph: titleGlyph(feed.title),
      coverTone: withTone(index + 1),
      coverImage: resolveCoverImageUrl(feed.image_url),
    }));

    const audiobookSources = subscriptions
      .filter((sub) => sub.source_type === "audiobook")
      .flatMap((sub, subIndex) => {
        const shelf = shelfBySubscription[sub.subscription_id] || [];
        return shelf.map((item, itemIndex) => ({
          id: `audiobook:${sub.subscription_id}:${item.item_id}`,
          sourceType: "audiobook" as const,
          itemId: item.item_id,
          collectionId: "audiobook" as const,
          title: safeTitle(item.title),
          subtitle: safeTitle(sub.title, "Audiobook"),
          summary: item.summary || "有字幕可直接时间轴精听，缺字幕可补生成。",
          stat: "Ready",
          coverGlyph: titleGlyph(item.title),
          coverTone: withTone(subIndex + itemIndex + 2),
          coverImage: resolveCoverImageUrl(item.cover_url),
        }));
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
        count: collectionSources[id].length,
      })),
    [collectionSources],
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
        <div
          className="absolute inset-0 rounded-[10px] bg-cover bg-center"
          style={{
            backgroundImage: `url("${source.coverImage.replaceAll('"', "%22")}")`,
          }}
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
      ? collectionSources[activeCollectionId].find(
          (source) => source.id === activeSourceId,
        ) || null
      : null;

  const continueItems = useMemo<ContinueItem[]>(() => {
    return continueRecords.map((record, index) => {
      let icon: ComponentType<{ className?: string }> = Target;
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

      const sourceTitle = safeTitle(record.title);
      let subtitle = safeTitle(record.subtitle, "Continue learning");
      let chapterTitle: string | null = null;
      if (
        record.source_type === "epub" &&
        typeof record.subtitle === "string"
      ) {
        const chapterTitleMatch = record.subtitle.match(
          /Chapter\s+\d+:\s*(.+)$/,
        );
        if (chapterTitleMatch?.[1]) {
          chapterTitle = chapterTitleMatch[1].trim();
          subtitle = chapterTitle;
        }
      }

      const title =
        record.source_type === "epub" && chapterTitle
          ? chapterTitle
          : sourceTitle;
      const detailSubtitle =
        record.source_type === "epub" && chapterTitle ? sourceTitle : subtitle;

      return {
        id: record.id,
        title,
        type: typeLabel,
        subtitle: detailSubtitle,
        modeBadge,
        chapterBadge,
        ...(typeof record.progress_percent === "number"
          ? { progress: Math.max(0, Math.min(100, record.progress_percent)) }
          : {}),
        coverGlyph: titleGlyph(record.title),
        coverTone: withTone(index + 1),
        coverImage: resolveCoverImageUrl(record.cover_image_url),
        actionText: "Continue",
        path: record.path,
        icon,
        sourceCollectionId: record.source_collection_id,
        sourceId: record.source_card_id,
      };
    });
  }, [continueRecords]);

  const isHomeFullyEmpty =
    !shelfLoading &&
    isNavFullyEmpty({
      continueItemsCount: continueItems.length,
      collectionCounts: {
        reading: collectionSources.reading.length,
        podcast: collectionSources.podcast.length,
        audiobook: collectionSources.audiobook.length,
      },
    });
  const isNoHistoryHomeState = !isHomeFullyEmpty && continueItems.length === 0;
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
      navigate(PODCAST_SOURCE_ENTRY_PATH);
      return;
    }
    setSearchParams({ collection: collectionId });
    scrollToTop();
  };

  const handleNoHistoryPrimaryStart = useCallback(
    (sourceType: CollectionId) => {
      navigate(getNoHistoryPrimaryPath(sourceType));
    },
    [navigate],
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
    if (source.sourceType === "podcast") {
      navigate(PODCAST_SOURCE_ENTRY_PATH);
      return;
    }
    setSearchParams({ collection: source.collectionId, source: source.id });
    if (source.sourceType === "epub") {
      void ensureEpubDetail(source.itemId);
    }
    scrollToTop();
  };

  const goHome = () => {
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
    if (!activeSource) return [];

    if (activeSource.sourceType === "epub") {
      const detail = epubDetails[activeSource.itemId];
      return [
        {
          id: "reading",
          title: "Immersive Reading",
          description: "先进入该书文章列表，再选择具体章节开始阅读。",
          path: `/reading?book_id=${encodeURIComponent(activeSource.itemId)}`,
          icon: TextSelect,
        },
        {
          id: "sentence-study",
          title: "Sentence Mastery",
          description: "先进入章节列表，逐句拆解学习。",
          path: `/sentence-study?book_id=${encodeURIComponent(activeSource.itemId)}`,
          icon: Target,
        },
        ...(detail?.resumeSourceId
          ? [
              {
                id: "resume-last",
                title: "Resume Last Chapter",
                description: "直接回到最近学习章节。",
                path: `/sentence-study?source_id=${encodeURIComponent(detail.resumeSourceId)}`,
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
          description: "进入来源频道，选择剧集播放。",
          path: `/podcast/feed/${activeSource.itemId}`,
          icon: Radio,
        },
        {
          id: "intensive-listening",
          title: "Interactive Transcript",
          description: "精听模式；缺字幕可在剧集详情转录。",
          path: `/podcast/feed/${activeSource.itemId}`,
          icon: Subtitles,
        },
      ];
    }

    return [
      {
        id: "audiobook-player",
        title: "Casual Listening",
        description: "进入有声书播放页，按章节听读。",
        path: `/audiobook/${encodeURIComponent(activeSource.itemId)}`,
        icon: Headphones,
      },
      {
        id: "timeline-study",
        title: "Timeline Subtitle Study",
        description: "时间轴字幕精听；缺字幕可生成转录。",
        path: `/player/audiobook/${encodeURIComponent(activeSource.itemId)}`,
        icon: Subtitles,
      },
    ];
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
          <main className="relative z-10 mx-auto flex min-h-[50vh] w-full max-w-6xl items-center justify-center px-5 lg:px-10">
            <Loader2 className="h-8 w-8 animate-spin text-accent-primary" />
          </main>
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
                onClick={() => void loadDashboard({ forceShelf: true })}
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
                      {continueItems.map((item) => (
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
                                  if (source) openSource(source);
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

                <section>
                  <div className="mb-4 flex items-center justify-between sm:mb-5">
                    <h2 className="text-lg font-bold tracking-tight text-text-primary sm:text-xl">
                      Explore Collections
                    </h2>
                    <span className="rounded-full border border-border-default bg-bg-elevated px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-text-muted sm:px-3 sm:text-xs">
                      {collections.length} Collections
                    </span>
                  </div>

                  <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
                    {collections.map((collection) => (
                      <button
                        key={collection.id}
                        type="button"
                        onClick={() => openCollection(collection.id)}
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
                          {collectionSources[collection.id]
                            .slice(0, 3)
                            .map((source, index) =>
                              renderMiniCover(source, index),
                            )}
                        </div>
                      </button>
                    ))}
                  </div>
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
                    onClick={() => navigate(PODCAST_SOURCE_ENTRY_PATH)}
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
              ) : (
                <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-5">
                  {collectionSources[activeCollectionId].map((source) => (
                    <button
                      key={source.id}
                      type="button"
                      onClick={() => openSource(source)}
                      className="group text-left"
                    >
                      <CoverCard item={source} />
                      <div className="mt-3 min-h-[60px] [@media(max-width:360px)]:min-h-[72px] sm:min-h-[44px]">
                        <p className="line-clamp-2 text-xs font-bold leading-snug text-text-primary [@media(max-width:360px)]:line-clamp-3 [@media(max-width:360px)]:text-[11px] sm:text-sm sm:line-clamp-1">
                          {source.title}
                        </p>
                        <p className="line-clamp-1 text-[11px] text-text-muted [@media(max-width:360px)]:hidden sm:text-xs">
                          {source.subtitle}
                        </p>
                      </div>
                    </button>
                  ))}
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
                  <CoverCard item={activeSource} />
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
