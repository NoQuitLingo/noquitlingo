import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
} from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import {
  BarChart2,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Compass,
  Download,
  Headphones,
  Home,
  Loader2,
  LogOut,
  Mic,
  Play,
  Radio,
  Settings,
  Sparkles,
  Subtitles,
  Target,
  TextSelect,
  User,
} from "lucide-react";

import { apiGet, apiPost } from "../api/auth";
import { useAuth } from "../context/AuthContext";

type DashboardView = "home" | "collection" | "source";
type CollectionId = "reading" | "podcast" | "audiobook";
type SourceType = "epub" | "podcast" | "audiobook" | "reading_source";

interface ReadingSource {
  source_id: string;
  name: string;
  source_type?: string;
  status?: string;
  last_sync_at?: string | null;
}

interface BookPrepareStatus {
  status?: "not_prepared" | "preparing" | "ready" | "failed" | "stale" | string;
  last_error_code?: string | null;
  last_error_message?: string | null;
  updated_at?: string | null;
  metadata?: Record<string, unknown>;
}

interface SourceBook {
  book_id: string;
  title: string;
  collection_id: string;
  media_type?: string;
  cover_url?: string | null;
  published_at?: string | null;
  is_latest?: boolean | null;
  prepare_status?: BookPrepareStatus | null;
}

interface ResolvedBundle {
  id: string;
  title: string;
  source_type: string;
  blocks?: Array<Record<string, unknown>>;
  full_text?: string;
  metadata?: Record<string, unknown>;
}

interface UnitItem {
  source_id: string;
  status?: "new" | "read" | "in_progress" | "completed";
  last_read?: string;
  last_studied_at?: string;
}

interface PodcastFeed {
  id: number;
  title: string;
  author?: string;
  description?: string;
  episode_count?: number;
  image_url?: string;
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

const tabItems = [
  { id: "home", label: "Home", icon: Home, path: null },
  { id: "library", label: "Library", icon: BookOpen, path: "/library" },
  { id: "discover", label: "Discover", icon: Compass, path: "/discover" },
  { id: "stats", label: "Stats", icon: BarChart2, path: "/performance" },
  { id: "settings", label: "Settings", icon: Settings, path: "/settings" },
] as const;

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

const getPrepareStatusLabel = (status?: string) => {
  if (status === "ready") {
    return { text: "Ready", className: "text-semantic-success" };
  }
  if (status === "preparing") {
    return { text: "Preparing", className: "text-semantic-info" };
  }
  if (status === "failed") {
    return { text: "Failed", className: "text-semantic-danger" };
  }
  if (status === "stale") {
    return { text: "Stale", className: "text-semantic-warning" };
  }
  return { text: "Not ready", className: "text-text-muted" };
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

const pickReadingSourceCover = (sourceId: string, books: SourceBook[]) => {
  const candidates = books
    .map((book) =>
      typeof book.cover_url === "string" ? book.cover_url.trim() : "",
    )
    .filter((url): url is string => url.length > 0);
  if (candidates.length === 0) {
    return undefined;
  }
  const hash = sourceId
    .split("")
    .reduce((acc, char) => (acc * 33 + char.charCodeAt(0)) >>> 0, 5381);
  return candidates[hash % candidates.length];
};

const backButtonClass =
  "inline-flex items-center gap-2 rounded-full border border-border-subtle bg-bg-surface px-4 py-2 text-sm font-semibold text-text-primary shadow-sm transition hover:bg-bg-base";

const UserPill = () => {
  const { user, logout } = useAuth() as {
    user?: { username?: string; email?: string } | null;
    logout: () => Promise<void>;
  };
  const menuRef = useRef<HTMLDivElement | null>(null);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  const name = user?.username || user?.email?.split("@")[0] || "Learner";

  useEffect(() => {
    const handlePointerDown = (event: MouseEvent) => {
      if (!menuRef.current) return;
      if (!menuRef.current.contains(event.target as Node)) {
        setIsMenuOpen(false);
      }
    };

    document.addEventListener("mousedown", handlePointerDown);
    return () => {
      document.removeEventListener("mousedown", handlePointerDown);
    };
  }, []);

  const handleLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      await logout();
    } finally {
      setIsMenuOpen(false);
      setIsLoggingOut(false);
    }
  };

  return (
    <div ref={menuRef} className="relative">
      <button
        type="button"
        onClick={() => setIsMenuOpen((prev) => !prev)}
        className="hidden items-center gap-2 rounded-full border border-border-subtle bg-bg-surface px-3 py-1.5 shadow-sm transition hover:bg-bg-elevated lg:inline-flex"
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
        aria-label="Open user menu"
      >
        <div className="flex h-8 w-8 items-center justify-center rounded-full bg-accent-primary text-text-inverse">
          <User className="h-4 w-4" />
        </div>
        <span className="max-w-32 truncate text-sm font-semibold text-text-primary">
          {name}
        </span>
        <ChevronDown className="h-4 w-4 text-text-muted" />
      </button>

      <button
        type="button"
        onClick={() => setIsMenuOpen((prev) => !prev)}
        className="inline-flex h-9 w-9 items-center justify-center rounded-full border border-border-subtle bg-bg-surface text-text-secondary transition hover:bg-bg-elevated lg:hidden"
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
        aria-label="Open user menu"
      >
        <User className="h-4 w-4" />
      </button>

      {isMenuOpen ? (
        <div
          role="menu"
          className="absolute right-0 top-full z-50 mt-2 w-44 rounded-xl border border-border-subtle bg-bg-surface p-1.5 shadow-lg"
        >
          <button
            type="button"
            onClick={() => void handleLogout()}
            disabled={isLoggingOut}
            className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm font-semibold text-text-secondary transition hover:bg-bg-elevated disabled:opacity-60"
          >
            <LogOut className="h-4 w-4" />
            <span>{isLoggingOut ? "Signing out..." : "Sign out"}</span>
          </button>
        </div>
      ) : null}
    </div>
  );
};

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
  const coverImage = item.coverImage;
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
      <div className="absolute left-2 top-2 inline-flex items-center rounded-full border border-border-default bg-bg-surface/95 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-text-primary">
        {label}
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
    useState<(typeof tabItems)[number]["id"]>("home");
  const [view, setView] = useState<DashboardView>("home");
  const [activeCollectionId, setActiveCollectionId] =
    useState<CollectionId | null>(null);
  const [activeSourceId, setActiveSourceId] = useState<string | null>(null);
  const [activeReadingBookId, setActiveReadingBookId] = useState<string | null>(
    null,
  );

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [podcastFeeds, setPodcastFeeds] = useState<PodcastFeed[]>([]);
  const [continueRecords, setContinueRecords] = useState<ContinueApiItem[]>([]);
  const [readingSources, setReadingSources] = useState<ReadingSource[]>([]);
  const [booksByReadingSource, setBooksByReadingSource] = useState<
    Record<string, SourceBook[]>
  >({});
  const [readingBooksLoading, setReadingBooksLoading] = useState<
    Record<string, boolean>
  >({});
  const [preparingReadingBook, setPreparingReadingBook] = useState<
    string | null
  >(null);

  const [epubDetails, setEpubDetails] = useState<Record<string, EpubDetail>>(
    {},
  );

  const fetchReadingSourceBooks = useCallback(async (sourceId: string) => {
    setReadingBooksLoading((prev) => ({ ...prev, [sourceId]: true }));
    try {
      const payload = (await apiGet(
        `/api/reading-sources/${encodeURIComponent(sourceId)}/books`,
      )) as {
        items?: SourceBook[];
      };
      setBooksByReadingSource((prev) => ({
        ...prev,
        [sourceId]: Array.isArray(payload.items) ? payload.items : [],
      }));
    } finally {
      setReadingBooksLoading((prev) => ({ ...prev, [sourceId]: false }));
    }
  }, []);

  const prepareReadingSourceBook = useCallback(
    async (sourceId: string, bookId: string) => {
      await apiPost(
        `/api/reading-sources/${encodeURIComponent(sourceId)}/books/${encodeURIComponent(bookId)}/prepare`,
        {},
      );
      await fetchReadingSourceBooks(sourceId);
    },
    [fetchReadingSourceBooks],
  );

  const startReadingSourceStudy = useCallback(
    async (
      sourceId: string,
      bookId: string,
      mode: "reading" | "sentence-study" | "source-study" = "source-study",
    ) => {
      const token = `${sourceId}:${bookId}`;
      setPreparingReadingBook(token);
      setError(null);
      try {
        const statusPayload = (await apiGet(
          `/api/reading-sources/${encodeURIComponent(sourceId)}/books/${encodeURIComponent(bookId)}/prepare`,
        )) as { prepare_status?: BookPrepareStatus };
        const currentStatus =
          statusPayload.prepare_status?.status || "not_prepared";
        if (currentStatus !== "ready") {
          await prepareReadingSourceBook(sourceId, bookId);
        }

        const payload = (await apiGet(
          `/api/reading-sources/${encodeURIComponent(sourceId)}/bundle?book_id=${encodeURIComponent(bookId)}`,
        )) as { bundle?: ResolvedBundle };
        const bundle = payload.bundle;
        const hasBlocks =
          Array.isArray(bundle?.blocks) && bundle.blocks.length > 0;
        const hasText = Boolean((bundle?.full_text || "").trim());
        if (!bundle || (!hasBlocks && !hasText)) {
          setError("Prepared content is empty. Please try another book.");
          return;
        }

        const localBookId =
          typeof bundle?.metadata?.local_book_id === "string"
            ? bundle.metadata.local_book_id.trim()
            : "";
        if (localBookId) {
          if (mode === "reading") {
            navigate(`/reading?book_id=${encodeURIComponent(localBookId)}`);
            return;
          }
          if (mode === "sentence-study") {
            navigate(
              `/sentence-study?book_id=${encodeURIComponent(localBookId)}`,
            );
            return;
          }
        }

        navigate(
          `/sources/study?source=${encodeURIComponent(sourceId)}&book=${encodeURIComponent(bookId)}`,
        );
      } catch (e: unknown) {
        setError(
          e instanceof Error ? e.message : "Failed to prepare source book",
        );
      } finally {
        setPreparingReadingBook(null);
      }
    },
    [navigate, prepareReadingSourceBook],
  );

  const loadDashboard = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [podcastResp, continueResp, readingResp] = (await Promise.all([
        apiGet("/api/podcast/feeds"),
        apiGet("/api/content/continue"),
        apiGet("/api/reading-sources"),
      ])) as [
        PodcastFeed[],
        { items?: ContinueApiItem[] },
        { items?: ReadingSource[] },
      ];

      setPodcastFeeds(Array.isArray(podcastResp) ? podcastResp : []);
      setContinueRecords(
        Array.isArray(continueResp?.items) ? continueResp.items : [],
      );
      setReadingSources(
        Array.isArray(readingResp?.items) ? readingResp.items : [],
      );
    } catch (e: unknown) {
      setError(e instanceof Error ? e.message : "Failed to load dashboard");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  useEffect(() => {
    const collectionParam =
      searchParams.get("library") || searchParams.get("collection");
    const sourceParam = searchParams.get("source");
    const bookParam = searchParams.get("book");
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

    setActiveTab("library");
    setActiveCollectionId(validCollection);
    if (validCollection === "reading" || validCollection === "audiobook") {
      setView("collection");
      setActiveSourceId(sourceParam || null);
      setActiveReadingBookId(
        validCollection === "reading" ? bookParam || null : null,
      );
      return;
    }

    if (sourceParam) {
      setView("source");
      setActiveSourceId(sourceParam);
      setActiveReadingBookId(null);
    } else {
      setView("collection");
      setActiveSourceId(null);
      setActiveReadingBookId(null);
    }
  }, [searchParams]);

  useEffect(() => {
    if (
      activeCollectionId !== "reading" &&
      activeCollectionId !== "audiobook"
    ) {
      return;
    }
    if (readingSources.length === 0) {
      setActiveSourceId(null);
      return;
    }

    const activeExists = readingSources.some(
      (source) => source.source_id === activeSourceId,
    );
    const sourceParamRaw = searchParams.get("source") || "";
    const sourceParam = sourceParamRaw.startsWith("reading-source:")
      ? sourceParamRaw.replace("reading-source:", "")
      : sourceParamRaw;
    const nextSourceId = activeExists
      ? activeSourceId
      : sourceParam || readingSources[0].source_id;
    if (!nextSourceId) {
      return;
    }
    if (nextSourceId !== activeSourceId) {
      setActiveSourceId(nextSourceId);
    }
    if (
      activeCollectionId === "reading" &&
      nextSourceId !== activeSourceId &&
      searchParams.get("book")
    ) {
      setActiveReadingBookId(null);
    }
    if (
      !booksByReadingSource[nextSourceId] &&
      !readingBooksLoading[nextSourceId]
    ) {
      void fetchReadingSourceBooks(nextSourceId);
    }
  }, [
    activeCollectionId,
    activeSourceId,
    booksByReadingSource,
    fetchReadingSourceBooks,
    readingBooksLoading,
    readingSources,
    searchParams,
  ]);

  useEffect(() => {
    if (readingSources.length === 0) {
      return;
    }
    const missingSourceIds = readingSources
      .map((source) => source.source_id)
      .filter(
        (sourceId) =>
          !(sourceId in booksByReadingSource) && !readingBooksLoading[sourceId],
      )
      .slice(0, 8);
    if (missingSourceIds.length === 0) {
      return;
    }
    void Promise.allSettled(
      missingSourceIds.map((sourceId) => fetchReadingSourceBooks(sourceId)),
    );
  }, [
    booksByReadingSource,
    fetchReadingSourceBooks,
    readingBooksLoading,
    readingSources,
  ]);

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
      const data = (await apiGet(
        `/api/content/units/epub/${encodeURIComponent(bookId)}/with-status`,
      )) as { units?: UnitItem[] };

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
    const readingSourceCards = readingSources.map((source, index) => {
      const itemId = source.source_id;
      const sourceBooks = booksByReadingSource[itemId] || [];
      const bookCount = sourceBooks.length;
      const coverImage = pickReadingSourceCover(itemId, sourceBooks);
      return {
        id: `reading-source:${itemId}`,
        sourceType: "reading_source" as const,
        itemId,
        collectionId: "reading" as const,
        title: safeTitle(source.name),
        subtitle: source.source_type || "Reading source",
        summary: "切换来源后可查看该来源的书单并直接开始学习。",
        stat: `${bookCount} books`,
        coverGlyph: titleGlyph(source.name),
        coverTone: withTone(index),
        coverImage,
      };
    });

    const podcastSources = podcastFeeds.map((feed, index) => ({
      id: `podcast:${feed.id}`,
      sourceType: "podcast" as const,
      itemId: String(feed.id),
      collectionId: "podcast" as const,
      title: safeTitle(feed.title),
      subtitle: feed.author || "Podcast channel",
      summary: "进入来源后选择剧集，精听模式支持转录字幕。",
      stat: `${feed.episode_count || 0} episodes`,
      coverGlyph: titleGlyph(feed.title),
      coverTone: withTone(index + 1),
      coverImage: feed.image_url,
    }));

    const audiobookSources = readingSources.map((source, index) => {
      const sourceBooks = booksByReadingSource[source.source_id] || [];
      const audiobookBooks = sourceBooks.filter(
        (book) => String(book.media_type || "").toLowerCase() === "audio",
      );
      const coverImage = pickReadingSourceCover(
        source.source_id,
        audiobookBooks,
      );
      return {
        id: `audiobook-source:${source.source_id}`,
        sourceType: "audiobook" as const,
        itemId: source.source_id,
        collectionId: "audiobook" as const,
        title: safeTitle(source.name),
        subtitle: source.source_type || "Subscribed source",
        summary: "从该订阅来源浏览音频资源并进入学习。",
        stat: `${audiobookBooks.length} audio items`,
        coverGlyph: titleGlyph(source.name),
        coverTone: withTone(index + 2),
        coverImage,
      };
    });

    return {
      reading: readingSourceCards,
      podcast: podcastSources,
      audiobook: audiobookSources,
    };
  }, [booksByReadingSource, podcastFeeds, readingSources]);

  const collections = useMemo(
    () =>
      (Object.keys(COLLECTION_META) as CollectionId[]).map((id) => ({
        id,
        ...COLLECTION_META[id],
        count: collectionSources[id].length,
      })),
    [collectionSources],
  );

  const readingCollectionPreviewSources = useMemo<SourceCard[]>(() => {
    const previewCards: SourceCard[] = [];
    let toneIndex = 0;

    for (const source of readingSources) {
      const sourceBooks = booksByReadingSource[source.source_id] || [];
      const coveredBooks = sourceBooks
        .filter(
          (book) =>
            typeof book.cover_url === "string" &&
            book.cover_url.trim().length > 0,
        )
        .sort(
          (a, b) =>
            safeDate(b.published_at || undefined) -
            safeDate(a.published_at || undefined),
        );

      for (const book of coveredBooks) {
        const coverImage =
          typeof book.cover_url === "string" ? book.cover_url.trim() : "";
        if (!coverImage) {
          continue;
        }
        previewCards.push({
          id: `reading-preview:${source.source_id}:${book.book_id}`,
          sourceType: "reading_source",
          itemId: source.source_id,
          collectionId: "reading",
          title: safeTitle(book.title),
          subtitle: safeTitle(source.name, "Reading source"),
          summary: "Prepared source EPUB cover preview",
          stat: "",
          coverGlyph: titleGlyph(book.title),
          coverTone: withTone(toneIndex),
          coverImage,
        });
        toneIndex += 1;
        if (previewCards.length >= 8) {
          return previewCards;
        }
      }
    }

    return previewCards.length > 0 ? previewCards : collectionSources.reading;
  }, [booksByReadingSource, collectionSources.reading, readingSources]);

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
          (source) =>
            source.id === activeSourceId ||
            (activeCollectionId === "reading" &&
              source.itemId === activeSourceId),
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

      return {
        id: record.id,
        title: safeTitle(record.title),
        type: typeLabel,
        subtitle: safeTitle(record.subtitle, "Continue learning"),
        ...(typeof record.progress_percent === "number"
          ? { progress: Math.max(0, Math.min(100, record.progress_percent)) }
          : {}),
        coverGlyph: titleGlyph(record.title),
        coverTone: withTone(index + 1),
        coverImage: record.cover_image_url || undefined,
        actionText: "Continue",
        path: record.path,
        icon,
        sourceCollectionId: record.source_collection_id,
        sourceId: record.source_card_id,
      };
    });
  }, [continueRecords]);

  const openCollection = (collectionId: CollectionId) => {
    setSearchParams({ library: collectionId });
    window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
  };

  const openSource = (source: SourceCard) => {
    const nextParams: Record<string, string> = {
      library: source.collectionId,
      source:
        source.sourceType === "reading_source" ||
        source.collectionId === "audiobook"
          ? source.itemId
          : source.id,
    };
    if (source.sourceType !== "reading_source") {
      delete nextParams.book;
    }
    setSearchParams(nextParams);
    if (source.sourceType === "epub") {
      void ensureEpubDetail(source.itemId);
    }
    if (
      source.sourceType === "reading_source" ||
      source.collectionId === "audiobook"
    ) {
      if (!booksByReadingSource[source.itemId]) {
        void fetchReadingSourceBooks(source.itemId);
      }
    }
    window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
  };

  const openReadingBook = (sourceId: string, bookId: string) => {
    setActiveReadingBookId(bookId);
    setSearchParams({
      library: "reading",
      source: sourceId,
      book: bookId,
    });
    window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
  };

  const goHome = () => {
    setSearchParams({});
    window.scrollTo({ top: 0, left: 0, behavior: "smooth" });
  };

  const goBack = () => {
    if (view === "source") {
      if (activeCollectionId) {
        setSearchParams({ library: activeCollectionId });
      } else {
        setSearchParams({});
      }
      return;
    }
    goHome();
  };

  const handleTabClick = (
    tabId: (typeof tabItems)[number]["id"],
    path: string | null,
  ) => {
    setActiveTab(tabId);
    if (!path) {
      goHome();
      return;
    }
    navigate(path);
  };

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

  const activeSourceBooks =
    (activeCollectionId === "reading" || activeCollectionId === "audiobook") &&
    activeSourceId
      ? booksByReadingSource[activeSourceId] || []
      : [];
  const activeReadingBooks =
    activeCollectionId === "reading" ? activeSourceBooks : [];
  const activeAudiobookBooks =
    activeCollectionId === "audiobook"
      ? activeSourceBooks.filter(
          (book) => String(book.media_type || "").toLowerCase() === "audio",
        )
      : [];
  const activeReadingBook =
    activeCollectionId === "reading" && activeReadingBookId
      ? activeReadingBooks.find(
          (book) => book.book_id === activeReadingBookId,
        ) || null
      : null;
  const activeReadingBookPrepareStatus =
    activeReadingBook?.prepare_status?.status || "not_prepared";
  const activeReadingBookPrepareLabel = getPrepareStatusLabel(
    activeReadingBookPrepareStatus,
  );

  return (
    <div className="relative min-h-screen overflow-hidden bg-bg-base pb-24 lg:pb-0">
      <div className="pointer-events-none fixed inset-0 -z-10 bg-gradient-to-b from-bg-elevated via-bg-surface to-bg-base" />
      <div className="pointer-events-none fixed inset-0 -z-10 opacity-30">
        <div className="absolute left-1/4 top-0 h-[600px] w-[600px] bg-gradient-radial from-accent-primary/15 via-transparent to-transparent blur-3xl" />
        <div className="absolute bottom-0 right-1/4 h-[800px] w-[800px] bg-gradient-radial from-accent-secondary/15 via-transparent to-transparent blur-3xl" />
      </div>
      <div
        className="pointer-events-none fixed inset-0 -z-10 opacity-[0.02]"
        style={{
          backgroundImage:
            "linear-gradient(rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px), linear-gradient(90deg, rgb(var(--color-border-default-rgb) / 0.5) 1px, transparent 1px)",
          backgroundSize: "80px 80px",
        }}
      />

      <nav className="sticky top-0 z-50 border-b border-border/90 bg-bg-surface/88 px-5 py-4 backdrop-blur-xl lg:px-10">
        <div className="relative mx-auto flex w-full max-w-6xl items-center justify-between gap-4">
          <div className="inline-flex items-center gap-2">
            <button
              type="button"
              onClick={goHome}
              className="inline-flex items-center gap-2"
              aria-label="Go home"
            >
              <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent-primary text-text-inverse shadow-sm">
                <Sparkles className="h-4 w-4" />
              </div>
              <span className="hidden text-lg font-bold tracking-tight text-text-primary sm:inline">
                English101
              </span>
            </button>
          </div>

          <div className="absolute left-1/2 hidden -translate-x-1/2 items-center gap-1 rounded-full border border-border bg-bg-surface/95 p-1 shadow-sm backdrop-blur-xl lg:flex">
            {tabItems.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => handleTabClick(tab.id, tab.path)}
                  className={`inline-flex items-center gap-2 rounded-full px-4 py-2 text-sm font-semibold transition-all ${
                    active
                      ? "bg-accent-primary text-text-inverse"
                      : "text-text-muted hover:bg-bg-elevated hover:text-text-primary"
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => navigate("/voice-lab")}
              className="hidden items-center gap-2 rounded-full bg-accent-primary px-4 py-2 text-sm font-semibold text-text-inverse transition hover:bg-accent-primary/90 active:scale-95 lg:inline-flex"
            >
              <Mic className="h-4 w-4" />
              <span>Voice Lab</span>
            </button>
            <UserPill />
          </div>
        </div>
      </nav>

      {loading ? (
        <main className="mx-auto flex min-h-[50vh] w-full max-w-6xl items-center justify-center px-5 lg:px-10">
          <Loader2 className="h-8 w-8 animate-spin text-accent-primary" />
        </main>
      ) : error ? (
        <main className="mx-auto w-full max-w-6xl px-5 py-12 lg:px-10">
          <div className="rounded-[2rem] border border-border bg-bg-surface/95 p-6 text-center shadow-xl backdrop-blur-xl">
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
        <main className="mx-auto w-full max-w-6xl px-5 pb-12 pt-8 lg:px-10">
          <section className="mb-10">
            <div className="mb-5 flex items-center justify-between gap-4">
              <div>
                <p className="mb-1 inline-flex items-center gap-2 rounded-full border border-border-subtle bg-bg-surface px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
                  <Sparkles className="h-3.5 w-3.5" />
                  Continue Learning
                </p>
                <h1 className="text-3xl font-bold tracking-tight text-text-primary lg:text-4xl">
                  Pick up where you left off.
                </h1>
              </div>
            </div>

            {continueItems.length > 0 ? (
              <div className="-mx-1 flex items-stretch gap-4 overflow-x-auto px-1 pb-2 no-scrollbar">
                {continueItems.map((item) => (
                  <div
                    key={item.id}
                    className="group flex min-w-[170px] max-w-[170px] flex-col"
                  >
                    <button
                      type="button"
                      onClick={() => navigate(item.path)}
                      className="flex w-full flex-1 flex-col text-left"
                    >
                      <CoverCard item={item} forceAspectClass="aspect-[2/3]" />
                      <div className="mt-3 min-h-[44px]">
                        <p className="truncate text-sm font-bold text-text-primary">
                          {item.title}
                        </p>
                        <p className="truncate text-xs text-text-muted">
                          {item.subtitle}
                        </p>
                      </div>
                    </button>
                    <div className="mt-2 h-7">
                      {item.sourceCollectionId && item.sourceId ? (
                        <button
                          type="button"
                          onClick={() => {
                            const source = collectionSources[
                              item.sourceCollectionId || "reading"
                            ].find(
                              (candidate) =>
                                candidate.id === item.sourceId ||
                                candidate.itemId === item.sourceId,
                            );
                            if (source) {
                              openSource(source);
                              return;
                            }
                            if (item.sourceCollectionId === "reading") {
                              navigate("/library?collection=reading");
                            } else if (
                              item.sourceCollectionId === "audiobook"
                            ) {
                              navigate("/library?collection=audiobook");
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-full border border-border-subtle bg-bg-surface px-2.5 py-1 text-[11px] font-semibold text-text-secondary"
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
              <div className="rounded-3xl border border-border bg-bg-surface/95 p-6 shadow-xl backdrop-blur-xl sm:p-8">
                <div className="flex items-start gap-4">
                  <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-bg-surface text-text-secondary">
                    <Compass className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <p className="text-base font-bold text-text-primary">
                      No recent learning activity yet
                    </p>
                    <p className="mt-1 text-sm text-text-muted">
                      Start one source first, then this area will show
                      mode-aware resume cards.
                    </p>
                    <div className="mt-4 flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => navigate("/library?collection=reading")}
                        className="inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-surface px-3 py-1.5 text-xs font-semibold text-text-secondary"
                      >
                        Start Reading
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate("/library?collection=podcast")}
                        className="inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-surface px-3 py-1.5 text-xs font-semibold text-text-secondary"
                      >
                        Start Podcast
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          navigate("/library?collection=audiobook")
                        }
                        className="inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-surface px-3 py-1.5 text-xs font-semibold text-text-secondary"
                      >
                        Start Audiobook
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => navigate("/discover")}
                        className="inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-surface px-3 py-1.5 text-xs font-semibold text-text-secondary"
                      >
                        Discover Sources
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </section>

          <section>
            <div className="mb-5 flex items-center justify-between">
              <h2 className="text-xl font-bold tracking-tight text-text-primary">
                Explore Library
              </h2>
              <span className="rounded-full border border-border-subtle bg-bg-surface px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
                {collections.length} Library
              </span>
            </div>

            <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
              {collections.map((collection) => (
                <button
                  key={collection.id}
                  type="button"
                  onClick={() =>
                    navigate(
                      `/library?collection=${encodeURIComponent(collection.id)}`,
                    )
                  }
                  className="group flex items-center justify-between gap-5 rounded-[2rem] border border-border bg-bg-surface/95 p-6 text-left shadow-xl backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5 hover:shadow-2xl"
                >
                  <div className="min-w-0 flex-1">
                    <h3 className="mb-1 text-lg font-bold text-text-primary">
                      {collection.title}
                    </h3>
                    <p className="line-clamp-2 text-sm text-text-muted">
                      {collection.description}
                    </p>
                    <div className="mt-3 inline-flex items-center gap-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
                      <span>{collection.count} sources</span>
                      <ChevronRight className="h-3.5 w-3.5 transition group-hover:translate-x-0.5" />
                    </div>
                  </div>

                  <div className="flex w-[108px] shrink-0 -space-x-7 justify-end">
                    {(collection.id === "reading"
                      ? readingCollectionPreviewSources
                      : collectionSources[collection.id]
                    )
                      .slice(0, 3)
                      .map((source, index) => renderMiniCover(source, index))}
                  </div>
                </button>
              ))}
            </div>
          </section>
        </main>
      )}

      {!loading &&
        !error &&
        view === "collection" &&
        activeCollectionId &&
        activeCollection && (
          <main className="mx-auto w-full max-w-6xl px-5 pb-12 pt-8 lg:px-10">
            <button
              type="button"
              onClick={goBack}
              className={`${backButtonClass} mb-6`}
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Back to Library</span>
            </button>

            <div className="mb-8">
              <h1 className="mb-2 text-3xl font-bold tracking-tight text-text-primary lg:text-5xl">
                {activeCollection.title}
              </h1>
              <p className="max-w-2xl text-text-muted">
                {activeCollection.description}
              </p>
            </div>

            {activeCollectionId === "reading" ? (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-[280px_1fr]">
                <section className="rounded-3xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl">
                  <div className="mb-3 flex items-center justify-between">
                    <p className="text-sm font-semibold text-text-primary">
                      Sources
                    </p>
                    <button
                      type="button"
                      onClick={() => navigate("/discover")}
                      className="rounded-full border border-border-default bg-bg-base px-2.5 py-1 text-[11px] font-semibold text-text-secondary"
                    >
                      Discover
                    </button>
                  </div>

                  <div className="space-y-2">
                    {collectionSources.reading.map((source) => {
                      const active = source.itemId === activeSourceId;
                      return (
                        <button
                          key={source.id}
                          type="button"
                          onClick={() => openSource(source)}
                          className={`w-full rounded-xl border p-3 text-left ${
                            active
                              ? "border-accent-primary bg-accent-primary/10"
                              : "border-border-default bg-bg-base"
                          }`}
                        >
                          <p className="truncate text-sm font-semibold text-text-primary">
                            {source.title}
                          </p>
                          <p className="mt-1 text-[11px] text-text-muted">
                            {source.stat}
                          </p>
                        </button>
                      );
                    })}
                    {collectionSources.reading.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border-default bg-bg-base p-3 text-xs text-text-muted">
                        No subscribed reading sources yet. Open Discover to
                        subscribe.
                      </div>
                    ) : null}
                  </div>
                </section>

                <section className="rounded-3xl border border-border bg-bg-surface/95 p-5 shadow-xl backdrop-blur-xl">
                  {!activeSourceId ? (
                    <p className="text-sm text-text-muted">
                      Select a source to view books.
                    </p>
                  ) : readingBooksLoading[activeSourceId] ? (
                    <div className="inline-flex items-center gap-2 text-sm text-text-muted">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading books...
                    </div>
                  ) : activeReadingBook ? (
                    <div className="space-y-4">
                      <div className="rounded-2xl border border-border-default bg-bg-base p-4">
                        <div className="flex items-start justify-between gap-3">
                          <div className="min-w-0">
                            <p className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                              Selected Book
                            </p>
                            <p className="mt-1 line-clamp-2 text-base font-bold text-text-primary">
                              {activeReadingBook.title}
                            </p>
                            <p className="mt-1 truncate text-xs text-text-muted">
                              {activeReadingBook.book_id}
                            </p>
                            <p
                              className={`mt-2 text-xs font-semibold ${activeReadingBookPrepareLabel.className}`}
                            >
                              {activeReadingBookPrepareLabel.text}
                            </p>
                          </div>
                          <button
                            type="button"
                            onClick={() => {
                              setActiveReadingBookId(null);
                              setSearchParams({
                                library: "reading",
                                source: activeSourceId,
                              });
                            }}
                            className="inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-surface px-3 py-1 text-xs font-semibold text-text-secondary"
                          >
                            <ChevronLeft className="h-3.5 w-3.5" />
                            Back to books
                          </button>
                        </div>
                        {(activeReadingBookPrepareStatus === "not_prepared" ||
                          activeReadingBookPrepareStatus === "failed" ||
                          activeReadingBookPrepareStatus === "stale") && (
                          <button
                            type="button"
                            onClick={() =>
                              void (async () => {
                                const token = `${activeSourceId}:${activeReadingBook.book_id}`;
                                setPreparingReadingBook(token);
                                setError(null);
                                try {
                                  await prepareReadingSourceBook(
                                    activeSourceId,
                                    activeReadingBook.book_id,
                                  );
                                } catch (e: unknown) {
                                  setError(
                                    e instanceof Error
                                      ? e.message
                                      : "Failed to prepare source book",
                                  );
                                } finally {
                                  setPreparingReadingBook(null);
                                }
                              })()
                            }
                            disabled={
                              preparingReadingBook ===
                              `${activeSourceId}:${activeReadingBook.book_id}`
                            }
                            className="mt-3 inline-flex items-center gap-2 rounded-full border border-border-default bg-bg-surface px-3 py-1.5 text-xs font-semibold text-text-secondary disabled:opacity-60"
                          >
                            {preparingReadingBook ===
                            `${activeSourceId}:${activeReadingBook.book_id}` ? (
                              <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : null}
                            Prepare this book now
                          </button>
                        )}
                      </div>

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <button
                          type="button"
                          disabled={
                            preparingReadingBook ===
                            `${activeSourceId}:${activeReadingBook.book_id}`
                          }
                          onClick={() =>
                            void startReadingSourceStudy(
                              activeSourceId,
                              activeReadingBook.book_id,
                              "reading",
                            )
                          }
                          className="group rounded-2xl border border-border-default bg-bg-base p-4 text-left transition hover:border-border-hover"
                        >
                          <div className="mb-2 inline-flex h-9 w-9 items-center justify-center rounded-full bg-bg-surface text-text-primary">
                            <TextSelect className="h-4.5 w-4.5" />
                          </div>
                          <p className="font-semibold text-text-primary">
                            Reading
                          </p>
                          <p className="mt-1 text-xs text-text-muted">
                            Open chapter-based reading mode for this book.
                          </p>
                        </button>

                        <button
                          type="button"
                          disabled={
                            preparingReadingBook ===
                            `${activeSourceId}:${activeReadingBook.book_id}`
                          }
                          onClick={() =>
                            void startReadingSourceStudy(
                              activeSourceId,
                              activeReadingBook.book_id,
                              "sentence-study",
                            )
                          }
                          className="group rounded-2xl border border-border-default bg-bg-base p-4 text-left transition hover:border-border-hover"
                        >
                          <div className="mb-2 inline-flex h-9 w-9 items-center justify-center rounded-full bg-bg-surface text-text-primary">
                            <Target className="h-4.5 w-4.5" />
                          </div>
                          <p className="font-semibold text-text-primary">
                            Sentence Study
                          </p>
                          <p className="mt-1 text-xs text-text-muted">
                            Open sentence-level study mode for this book.
                          </p>
                        </button>

                        <button
                          type="button"
                          disabled={
                            preparingReadingBook ===
                            `${activeSourceId}:${activeReadingBook.book_id}`
                          }
                          onClick={() =>
                            void startReadingSourceStudy(
                              activeSourceId,
                              activeReadingBook.book_id,
                              "source-study",
                            )
                          }
                          className="group rounded-2xl border border-border-default bg-bg-base p-4 text-left transition hover:border-border-hover"
                        >
                          <div className="mb-2 inline-flex h-9 w-9 items-center justify-center rounded-full bg-bg-surface text-text-primary">
                            {preparingReadingBook ===
                            `${activeSourceId}:${activeReadingBook.book_id}` ? (
                              <Loader2 className="h-4.5 w-4.5 animate-spin" />
                            ) : (
                              <Play className="h-4.5 w-4.5" />
                            )}
                          </div>
                          <p className="font-semibold text-text-primary">
                            Source Preview
                          </p>
                          <p className="mt-1 text-xs text-text-muted">
                            Open source-resolved preview as fallback mode.
                          </p>
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                      {activeReadingBooks.map((book, index) => {
                        const token = `${activeSourceId}:${book.book_id}`;
                        const publishedLabel = book.published_at
                          ? new Date(book.published_at).toLocaleDateString()
                          : null;
                        const prepareStatus =
                          book.prepare_status?.status || "not_prepared";
                        const prepareLabel =
                          getPrepareStatusLabel(prepareStatus);
                        const bookCard: SourceCard = {
                          id: `reading-book:${token}`,
                          sourceType: "reading_source",
                          itemId: book.book_id,
                          collectionId: "reading",
                          title: safeTitle(book.title),
                          subtitle: book.media_type?.toUpperCase() || "Book",
                          summary: "",
                          stat: publishedLabel || "Source book",
                          coverGlyph: titleGlyph(book.title),
                          coverTone: withTone(index + 1),
                          coverImage:
                            typeof book.cover_url === "string" &&
                            book.cover_url.trim()
                              ? book.cover_url
                              : undefined,
                        };
                        return (
                          <article
                            key={book.book_id}
                            className="group text-left"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                openReadingBook(activeSourceId, book.book_id)
                              }
                              className="w-full text-left"
                            >
                              <CoverCard
                                item={bookCard}
                                forceAspectClass="aspect-[2/3]"
                              />
                              <div className="mt-3 min-h-[56px]">
                                <p className="line-clamp-2 text-sm font-bold text-text-primary">
                                  {book.title}
                                </p>
                                <p className="mt-1 truncate text-xs text-text-muted">
                                  {publishedLabel || book.book_id}
                                </p>
                              </div>
                            </button>
                            <div className="mt-2 flex items-center justify-between gap-2">
                              {book.is_latest ? (
                                <span className="inline-flex items-center rounded-full border border-border-default bg-bg-surface px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-text-secondary">
                                  Latest
                                </span>
                              ) : (
                                <span className="text-[10px] text-text-muted">
                                  {book.media_type || "epub"}
                                </span>
                              )}
                              <span
                                className={`shrink-0 whitespace-nowrap text-[10px] font-semibold ${prepareLabel.className}`}
                              >
                                {prepareLabel.text}
                              </span>
                              {prepareStatus === "ready" ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-semantic-success/40 bg-semantic-success/10 px-2.5 py-1 text-[11px] font-semibold text-semantic-success">
                                  <CheckCircle2 className="h-3.5 w-3.5" />
                                  Downloaded
                                </span>
                              ) : (
                                <button
                                  type="button"
                                  disabled={preparingReadingBook === token}
                                  onClick={() =>
                                    void (async () => {
                                      setPreparingReadingBook(token);
                                      setError(null);
                                      try {
                                        await prepareReadingSourceBook(
                                          activeSourceId,
                                          book.book_id,
                                        );
                                      } catch (e: unknown) {
                                        setError(
                                          e instanceof Error
                                            ? e.message
                                            : "Failed to prepare source book",
                                        );
                                      } finally {
                                        setPreparingReadingBook(null);
                                      }
                                    })()
                                  }
                                  className="inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-surface px-2.5 py-1 text-[11px] font-semibold text-text-secondary disabled:opacity-60"
                                >
                                  {preparingReadingBook === token ? (
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                  ) : (
                                    <Download className="h-3.5 w-3.5" />
                                  )}
                                  {preparingReadingBook === token
                                    ? "Downloading"
                                    : "Download"}
                                </button>
                              )}
                            </div>
                          </article>
                        );
                      })}
                      {activeReadingBooks.length === 0 ? (
                        <p className="text-sm text-text-muted">
                          No books found in this source.
                        </p>
                      ) : null}
                    </div>
                  )}
                </section>
              </div>
            ) : activeCollectionId === "audiobook" ? (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-[280px_1fr]">
                <section className="rounded-3xl border border-border bg-bg-surface/95 p-4 shadow-xl backdrop-blur-xl">
                  <div className="mb-3 flex items-center justify-between">
                    <p className="text-sm font-semibold text-text-primary">
                      Sources
                    </p>
                    <button
                      type="button"
                      onClick={() => navigate("/discover")}
                      className="rounded-full border border-border-default bg-bg-base px-2.5 py-1 text-[11px] font-semibold text-text-secondary"
                    >
                      Discover
                    </button>
                  </div>

                  <div className="space-y-2">
                    {collectionSources.audiobook.map((source) => {
                      const active = source.itemId === activeSourceId;
                      return (
                        <button
                          key={source.id}
                          type="button"
                          onClick={() => openSource(source)}
                          className={`w-full rounded-xl border p-3 text-left ${
                            active
                              ? "border-accent-primary bg-accent-primary/10"
                              : "border-border-default bg-bg-base"
                          }`}
                        >
                          <p className="truncate text-sm font-semibold text-text-primary">
                            {source.title}
                          </p>
                          <p className="mt-1 text-[11px] text-text-muted">
                            {source.stat}
                          </p>
                        </button>
                      );
                    })}
                    {collectionSources.audiobook.length === 0 ? (
                      <div className="rounded-xl border border-dashed border-border-default bg-bg-base p-3 text-xs text-text-muted">
                        No subscribed sources yet. Open Discover to subscribe.
                      </div>
                    ) : null}
                  </div>
                </section>

                <section className="rounded-3xl border border-border bg-bg-surface/95 p-5 shadow-xl backdrop-blur-xl">
                  {!activeSourceId ? (
                    <p className="text-sm text-text-muted">
                      Select a source to view audiobook resources.
                    </p>
                  ) : readingBooksLoading[activeSourceId] ? (
                    <div className="inline-flex items-center gap-2 text-sm text-text-muted">
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Loading audiobook resources...
                    </div>
                  ) : (
                    <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                      {activeAudiobookBooks.map((book, index) => {
                        const bookCard: SourceCard = {
                          id: `audiobook-book:${activeSourceId}:${book.book_id}`,
                          sourceType: "audiobook",
                          itemId: book.book_id,
                          collectionId: "audiobook",
                          title: safeTitle(book.title),
                          subtitle: "Audio resource",
                          summary: "",
                          stat: "Source item",
                          coverGlyph: titleGlyph(book.title),
                          coverTone: withTone(index + 1),
                          coverImage:
                            typeof book.cover_url === "string" &&
                            book.cover_url.trim()
                              ? book.cover_url
                              : undefined,
                        };

                        return (
                          <article
                            key={book.book_id}
                            className="group text-left"
                          >
                            <button
                              type="button"
                              onClick={() =>
                                navigate(
                                  `/sources/study?source=${encodeURIComponent(activeSourceId)}&book=${encodeURIComponent(book.book_id)}`,
                                )
                              }
                              className="w-full text-left"
                            >
                              <CoverCard
                                item={bookCard}
                                forceAspectClass="aspect-[2/3]"
                              />
                              <div className="mt-3 min-h-[56px]">
                                <p className="line-clamp-2 text-sm font-bold text-text-primary">
                                  {book.title}
                                </p>
                                <p className="mt-1 truncate text-xs text-text-muted">
                                  {book.book_id}
                                </p>
                              </div>
                            </button>
                          </article>
                        );
                      })}
                      {activeAudiobookBooks.length === 0 ? (
                        <p className="text-sm text-text-muted">
                          No audiobook resources found in this source.
                        </p>
                      ) : null}
                    </div>
                  )}
                </section>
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
                    <div className="mt-3 min-h-[44px]">
                      <p className="truncate text-sm font-bold text-text-primary">
                        {source.title}
                      </p>
                      <p className="truncate text-xs text-text-muted">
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
          <main className="mx-auto w-full max-w-5xl px-5 pb-20 pt-8 lg:px-10">
            <button
              type="button"
              onClick={goBack}
              className={`${backButtonClass} mb-6`}
            >
              <ChevronLeft className="h-4 w-4" />
              <span>Back to Sources</span>
            </button>

            <div className="grid grid-cols-1 gap-8 md:grid-cols-[220px_1fr]">
              <CoverCard item={activeSource} />
              <div>
                <p className="mb-3 inline-flex items-center gap-1 rounded-full border border-border-default bg-bg-base px-3 py-1 text-xs font-semibold uppercase tracking-wider text-text-muted">
                  {COLLECTION_META[activeCollectionId].title}
                </p>
                <h1 className="mb-2 text-3xl font-bold tracking-tight text-text-primary lg:text-5xl">
                  {activeSource.title}
                </h1>
                <p className="mb-5 text-lg text-text-muted">
                  {activeSource.subtitle}
                </p>
                <p className="mb-8 max-w-2xl leading-relaxed text-text-secondary">
                  {activeSource.summary}
                </p>

                <div className="mb-4 flex items-center justify-between">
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
                        className="group rounded-2xl border border-border bg-bg-surface/95 p-4 text-left shadow-lg backdrop-blur-xl transition-all duration-300 hover:-translate-y-0.5 hover:border-border-hover hover:shadow-xl"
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

      {view === "home" && (
        <>
          <div className="fixed bottom-24 right-6 z-40 lg:hidden">
            <button
              type="button"
              onClick={() => navigate("/voice-lab")}
              className="inline-flex items-center gap-2 rounded-full border border-border-subtle bg-bg-surface px-4 py-3 text-sm font-semibold text-text-primary shadow-lg shadow-accent-primary/10 transition hover:bg-bg-base"
              aria-label="Open voice lab"
            >
              <span className="inline-flex h-7 w-7 items-center justify-center rounded-full bg-accent-primary text-text-inverse">
                <Radio className="h-4 w-4" />
              </span>
              <span>Voice</span>
            </button>
          </div>

          <nav className="fixed bottom-0 left-0 right-0 z-40 border-t border-border-subtle bg-bg-surface/95 px-5 pb-[calc(env(safe-area-inset-bottom,0px)+10px)] pt-2.5 backdrop-blur-xl lg:hidden">
            <div className="flex items-center justify-between">
              {tabItems.map((tab) => {
                const Icon = tab.icon;
                const active = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    onClick={() => handleTabClick(tab.id, tab.path)}
                    className={`flex min-w-[56px] flex-col items-center gap-1 rounded-lg px-2 py-1 text-[10px] font-semibold transition-colors ${
                      active
                        ? "bg-accent-primary/10 text-accent-primary"
                        : "text-text-muted"
                    }`}
                  >
                    <Icon className="h-5 w-5" />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </div>
          </nav>
        </>
      )}
    </div>
  );
}
