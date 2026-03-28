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
  Image,
  ScrollView,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from "react-native";
import {
  cacheDirectory,
  createDownloadResumable,
  getInfoAsync,
  makeDirectoryAsync,
} from "expo-file-system/legacy";
import { useRouter, useSegments } from "expo-router";
import {
  apiGet,
  authService,
  podcastApi,
  sourcesApi,
  type ItunesSearchResult,
  type PodcastFeed,
  type SourceDiscoverItem,
  type SourceShelfItem,
} from "@lumoralingo/api";
import { useQuery } from "@tanstack/react-query";
import { mapBackendRouteToMobile } from "../src/utils/mobileRouteMapper";
import { trackEvent, trackScreenView } from "../src/utils/analyticsTracker";
import { getApiBaseUrl } from "../src/lib/platform-init";
import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  Compass,
  Headphones,
  Play,
  Radio,
  Subtitles,
  Target,
} from "lucide-react-native";

type DashboardView = "home" | "collection" | "source";
type CollectionId = "reading" | "podcast" | "audiobook";
type SourceType = "epub" | "podcast" | "audiobook";

type ContinueApiItem = {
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
};

type ContinueResponse = {
  items?: ContinueApiItem[];
};

type EpubCatalogItem = {
  id?: string;
  filename?: string;
  thumbnail_url?: string | null;
};

type EpubCatalogResponse = {
  items?: EpubCatalogItem[];
};

type UnitItem = {
  source_id: string;
  status?: "new" | "read" | "in_progress" | "completed";
  last_read?: string;
  last_studied_at?: string;
};

type EpubUnitsWithStatusResponse = {
  units?: UnitItem[];
};

type EpubDetail = {
  loading: boolean;
  resumeSourceId: string | null;
  chapterCount: number;
  studiedCount: number;
};

type SourceCard = {
  id: string;
  sourceType: SourceType;
  itemId: string;
  collectionId: CollectionId;
  title: string;
  subtitle: string;
  summary: string;
  stat: string;
  coverGlyph: string;
  coverImage?: string;
  toneIndex: number;
};

type ContinueItem = {
  id: string;
  title: string;
  type: string;
  subtitle: string;
  modeBadge?: string;
  chapterBadge?: string;
  progress?: number;
  coverGlyph: string;
  coverImage?: string;
  path: string;
  icon: ComponentType<{ size?: number; color?: string }>;
  sourceCollectionId?: CollectionId;
  sourceId?: string;
};

type LearningMode = {
  id: string;
  title: string;
  description: string;
  path: string;
  icon: ComponentType<{ size?: number; color?: string }>;
};

type DiscoverRailData = {
  readingSources: SourceDiscoverItem[];
  audiobookSources: SourceDiscoverItem[];
  podcastSources: ItunesSearchResult[];
  errorMessage: string | null;
};

type DiscoverMarqueeItem = {
  key: string;
  sourceType: "reading" | "audiobook" | "podcast";
  title: string;
  subtitle: string;
  summary: string;
  coverImage?: string;
  meta: string;
  supports?: string[];
  isSubscribed: boolean;
  payload:
    | {
        kind: "discover";
        item: SourceDiscoverItem;
      }
    | {
        kind: "podcast";
        item: ItunesSearchResult;
      };
};

const PODCAST_SOURCE_ENTRY_PATH = "/podcast?from=nav&collection=podcast";

const COLOR_TONES = [
  { base: "rgba(184, 198, 214, 0.16)", orb: "rgba(184, 198, 214, 0.24)" },
  { base: "rgba(113, 170, 224, 0.14)", orb: "rgba(113, 170, 224, 0.22)" },
  { base: "rgba(110, 196, 196, 0.13)", orb: "rgba(110, 196, 196, 0.2)" },
  { base: "rgba(206, 174, 116, 0.14)", orb: "rgba(206, 174, 116, 0.22)" },
  { base: "rgba(156, 172, 196, 0.15)", orb: "rgba(156, 172, 196, 0.23)" },
];

const COLOR_ICON_PRIMARY = "#1b1f24";
const COLOR_ICON_MUTED = "#4b5563";
const COLOR_ICON_SUBTLE = "#6b7280";

const COLLECTION_META: Record<
  CollectionId,
  {
    title: string;
    subtitle: string;
    description: string;
    icon: ComponentType<{ size?: number; color?: string }>;
  }
> = {
  reading: {
    title: "Reading Sources",
    subtitle: "EPUB books and articles",
    description: "Choose a source, then open reading or sentence workflows.",
    icon: BookOpen,
  },
  podcast: {
    title: "Podcast Sources",
    subtitle: "Subscribed channels",
    description: "Open channel feeds and enter intensive transcript sessions.",
    icon: Radio,
  },
  audiobook: {
    title: "Audiobook Sources",
    subtitle: "Narrated books",
    description: "Use one source for casual listening and timeline study.",
    icon: Headphones,
  },
};

const safeDate = (value?: string) => {
  if (!value) return 0;
  const ts = new Date(value).getTime();
  return Number.isFinite(ts) ? ts : 0;
};

const safeTitle = (value?: string, fallback = "Untitled") => {
  const trimmed = (value || "").trim();
  return trimmed || fallback;
};

const resolveAssetUrl = (value?: string | null) => {
  const trimmed = (value || "").trim();
  if (!trimmed) return undefined;
  if (trimmed.startsWith("http://") || trimmed.startsWith("https://")) {
    return trimmed;
  }
  const base = getApiBaseUrl().replace(/\/$/, "");
  if (!base) return trimmed;
  if (trimmed.startsWith("/")) {
    return `${base}${trimmed}`;
  }
  return `${base}/${trimmed}`;
};

const isProtectedAssetUrl = (value?: string) => {
  if (!value) return false;
  return value.includes("/api/content/asset");
};

const NAV_COVER_CACHE_DIR = cacheDirectory
  ? `${cacheDirectory}nav-covers/`
  : null;

const coverDownloadInflight = new Map<string, Promise<string | null>>();

const hashCoverUrl = (value: string) => {
  let hash = 0;
  for (let i = 0; i < value.length; i += 1) {
    hash = (hash << 5) - hash + value.charCodeAt(i);
    hash |= 0;
  }
  return Math.abs(hash).toString(36);
};

const ensureNavCoverCacheDir = async () => {
  if (!NAV_COVER_CACHE_DIR) return false;
  const info = await getInfoAsync(NAV_COVER_CACHE_DIR);
  if (!info.exists) {
    await makeDirectoryAsync(NAV_COVER_CACHE_DIR, { intermediates: true });
  }
  return true;
};

const cacheProtectedCover = async (url: string, token: string) => {
  if (!NAV_COVER_CACHE_DIR) return null;

  const existing = coverDownloadInflight.get(url);
  if (existing) return existing;

  const task = (async () => {
    const downloadWithToken = async (accessToken: string) => {
      const filePath = `${NAV_COVER_CACHE_DIR}${hashCoverUrl(url)}.img`;
      const cachedInfo = await getInfoAsync(filePath);
      if (cachedInfo.exists) {
        return cachedInfo.uri || filePath;
      }

      const resumable = createDownloadResumable(url, filePath, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });
      const result = await resumable.downloadAsync();
      return result?.uri || filePath;
    };

    try {
      const ready = await ensureNavCoverCacheDir();
      if (!ready) return null;
      try {
        return await downloadWithToken(token);
      } catch {
        await authService.refreshAccessToken();
        const refreshedToken = await authService.getAccessToken();
        if (!refreshedToken) return null;
        return await downloadWithToken(refreshedToken);
      }
    } catch {
      return null;
    } finally {
      coverDownloadInflight.delete(url);
    }
  })();

  coverDownloadInflight.set(url, task);
  return task;
};

const withAuthNonce = (uri: string) =>
  uri.includes("?") ? `${uri}&_auth=1` : `${uri}?_auth=1`;

const buildImageSource = (uri: string) => ({ uri });

const titleGlyph = (value?: string) => {
  const normalized = safeTitle(value, "EN");
  const parts = normalized.split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    return normalized.slice(0, 2).toUpperCase();
  }
  return `${parts[0][0] || "E"}${parts[1][0] || "N"}`.toUpperCase();
};

const withTone = (index: number) => COLOR_TONES[index % COLOR_TONES.length];

const isBuiltinLocalSource = (sourceId: string) =>
  sourceId.startsWith("builtin:") && sourceId.endsWith(":local");

const interleave = <T,>(groups: T[][]) => {
  const max = Math.max(0, ...groups.map((group) => group.length));
  const result: T[] = [];
  for (let i = 0; i < max; i += 1) {
    for (const group of groups) {
      if (group[i]) result.push(group[i]);
    }
  }
  return result;
};

const buildRowItems = <T,>(items: T[], minCount: number, offset = 0) => {
  if (items.length === 0) return [] as T[];
  const normalizedOffset = offset % items.length;
  const rotated = items
    .slice(normalizedOffset)
    .concat(items.slice(0, normalizedOffset));
  const result: T[] = [];
  while (result.length < minCount) {
    result.push(rotated[result.length % rotated.length]);
  }
  return result;
};

const isNavFullyEmpty = (input: {
  continueItemsCount: number;
  collectionCounts: { reading: number; podcast: number; audiobook: number };
}) => {
  if (input.continueItemsCount > 0) return false;
  return (
    input.collectionCounts.reading === 0 &&
    input.collectionCounts.podcast === 0 &&
    input.collectionCounts.audiobook === 0
  );
};

const getNoHistoryPrimaryPath = (sourceType: CollectionId) => {
  if (sourceType === "reading") return "/reading";
  if (sourceType === "podcast") return PODCAST_SOURCE_ENTRY_PATH;
  return "/audiobook";
};

const SectionHeader = ({
  title,
  subtitle,
  rightLabel,
}: {
  title: string;
  subtitle: string;
  rightLabel?: string;
}) => (
  <View className="mb-4 mt-7 flex-row items-end justify-between gap-3">
    <View className="flex-1 pr-2">
      <Text className="text-text-primary text-lg font-bold">{title}</Text>
      <Text className="text-text-muted text-xs mt-1">{subtitle}</Text>
    </View>
    {rightLabel ? (
      <View className="px-2.5 py-1 rounded-full border border-border-default bg-bg-elevated">
        <Text className="text-text-muted text-[10px] uppercase font-bold">
          {rightLabel}
        </Text>
      </View>
    ) : null}
  </View>
);

const CoverCard = ({
  title,
  subtitle,
  coverGlyph,
  coverImage,
  toneIndex,
  typeLabel,
  modeBadge,
  chapterBadge,
  progress,
  square,
  showBorder = true,
}: {
  title: string;
  subtitle: string;
  coverGlyph: string;
  coverImage?: string;
  toneIndex: number;
  typeLabel: string;
  modeBadge?: string;
  chapterBadge?: string;
  progress?: number;
  square?: boolean;
  showBorder?: boolean;
}) => {
  const tone = withTone(toneIndex);
  const imageSource = coverImage ? buildImageSource(coverImage) : null;
  const pillBorderClass = showBorder ? "border border-border-subtle" : "";
  return (
    <View
      className={`relative w-full overflow-hidden rounded-xl ${
        showBorder ? "border border-border-subtle" : ""
      }`}
      style={{
        aspectRatio: square ? 1 : 2 / 3,
        backgroundColor: tone.base,
      }}
    >
      <View
        className="absolute -right-8 -top-8 h-24 w-24 rounded-full"
        style={{ backgroundColor: tone.orb }}
      />

      {imageSource ? (
        <Image
          source={imageSource}
          resizeMode="cover"
          className="absolute inset-0"
        />
      ) : (
        <View className="absolute inset-x-2 top-8 rounded-lg bg-bg-surface/80 px-2 py-2">
          <Text
            className="text-text-primary text-[11px] font-bold"
            numberOfLines={2}
          >
            {title}
          </Text>
          <Text className="text-text-muted text-[9px] mt-1" numberOfLines={1}>
            {subtitle}
          </Text>
        </View>
      )}

      <View className="absolute inset-x-2 top-2 flex-row items-start justify-between gap-2">
        <View
          className={`rounded-full bg-bg-surface/90 px-2 py-1 ${pillBorderClass}`}
        >
          <Text className="text-text-primary text-[9px] font-bold uppercase">
            {typeLabel}
          </Text>
        </View>

        {(modeBadge || chapterBadge) && (
          <View className="items-end">
            {modeBadge ? (
              <View
                className={`mb-1 rounded-full bg-bg-surface/85 px-2 py-1 ${pillBorderClass}`}
              >
                <Text className="text-text-muted text-[9px] font-bold uppercase">
                  {modeBadge}
                </Text>
              </View>
            ) : null}
            {chapterBadge ? (
              <View
                className={`rounded-full bg-bg-surface/85 px-2 py-1 ${pillBorderClass}`}
              >
                <Text className="text-text-muted text-[9px] font-bold uppercase">
                  {chapterBadge}
                </Text>
              </View>
            ) : null}
          </View>
        )}
      </View>

      <View className="absolute inset-x-3 bottom-3 flex-row items-end justify-between">
        <Text className="text-text-primary text-xl font-bold">
          {coverGlyph}
        </Text>
        {typeof progress === "number" ? (
          <View className="rounded-full bg-bg-surface/85 px-2 py-1">
            <Text className="text-text-secondary text-[10px] font-bold">
              {progress}%
            </Text>
          </View>
        ) : null}
      </View>

      {typeof progress === "number" ? (
        <View className="absolute left-0 right-0 bottom-0 h-1.5 bg-bg-elevated/70">
          <View
            className="h-full bg-accent-primary"
            style={{ width: `${Math.max(progress, 4)}%` }}
          />
        </View>
      ) : null}
    </View>
  );
};

const MiniCoverStack = ({
  sources,
  fallbackGlyph,
}: {
  sources: SourceCard[];
  fallbackGlyph: string;
}) => (
  <View className="h-14 w-[104px] flex-row items-end justify-end">
    {[0, 1, 2].map((idx) => {
      const source = sources[idx];
      const tone = withTone(source?.toneIndex || idx);
      const glyph = source?.coverGlyph || fallbackGlyph;
      const imageSource = source?.coverImage
        ? buildImageSource(source.coverImage)
        : null;
      return (
        <View
          key={idx}
          className={`h-14 w-10 rounded-lg overflow-hidden items-center justify-end pb-1.5 ${
            idx > 0 ? "-ml-3" : ""
          }`}
          style={{
            zIndex: 3 - idx,
            opacity: 1 - idx * 0.12,
            backgroundColor: tone.base,
          }}
        >
          {imageSource ? (
            <Image
              source={imageSource}
              resizeMode="cover"
              className="absolute inset-0"
            />
          ) : null}
          <Text className="text-[9px] font-bold text-text-primary">
            {glyph}
          </Text>
        </View>
      );
    })}
  </View>
);

const NoHistoryTaskHero = ({
  onStartReading,
  onStartPodcast,
  onStartAudiobook,
  onOpenDiscover,
}: {
  onStartReading: () => void;
  onStartPodcast: () => void;
  onStartAudiobook: () => void;
  onOpenDiscover: () => void;
}) => (
  <View className="rounded-3xl border border-border-default bg-bg-surface px-4 py-4">
    <Text className="text-text-primary text-2xl font-bold">
      Start your first 5-minute session
    </Text>
    <Text className="text-text-secondary text-xs mt-2 leading-5">
      One tap opens the real learning workspace.
    </Text>

    <Text className="text-text-primary text-[10px] mt-4 uppercase font-bold">
      Quick actions
    </Text>
    <View className="mt-2 gap-2">
      <TouchableOpacity
        className="rounded-2xl bg-accent-primary px-4 py-3.5 flex-row items-center justify-center"
        onPress={onStartReading}
      >
        <Text className="text-text-inverse text-sm font-semibold mr-1.5">
          Start Reading
        </Text>
        <ArrowRight size={14} color="#F5F5F7" />
      </TouchableOpacity>

      <View className="flex-row gap-2">
        <TouchableOpacity
          className="flex-1 rounded-2xl border border-border-default bg-bg-elevated px-3 py-2.5 items-center"
          onPress={onStartPodcast}
        >
          <Text className="text-text-secondary text-xs font-semibold">
            Start Podcast
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          className="flex-1 rounded-2xl border border-border-default bg-bg-elevated px-3 py-2.5 items-center"
          onPress={onStartAudiobook}
        >
          <Text className="text-text-secondary text-xs font-semibold">
            Start Audiobook
          </Text>
        </TouchableOpacity>
      </View>
    </View>

    <View className="mt-4 border-t border-border-default pt-3">
      <Text className="text-text-muted text-[10px] uppercase font-bold">
        Discover sources first
      </Text>
      <TouchableOpacity
        className="mt-2 rounded-2xl border border-border-default bg-bg-elevated px-3 py-3"
        onPress={onOpenDiscover}
      >
        <View className="flex-row items-center">
          <Compass size={14} color={COLOR_ICON_MUTED} />
          <Text className="text-text-primary text-sm font-semibold ml-1.5">
            Find something to learn
          </Text>
          <ArrowRight
            size={13}
            color={COLOR_ICON_MUTED}
            style={{ marginLeft: 6 }}
          />
        </View>
        <Text className="text-text-muted text-xs mt-1">
          Explore reading, podcasts, and audiobooks
        </Text>
      </TouchableOpacity>
    </View>
  </View>
);

export default function NavScreen() {
  const router = useRouter();
  const segments = useSegments();
  const { width: viewportWidth } = useWindowDimensions();

  const contentWidth = Math.max(280, viewportWidth - 32);
  const continueCardWidth = Math.min(182, Math.max(150, contentWidth * 0.46));
  const sourceCardWidth = Math.max(120, (contentWidth - 8) / 2);
  const discoverCardWidth = Math.min(198, Math.max(160, contentWidth * 0.54));
  const modeCardWidth =
    viewportWidth >= 420 ? Math.max(120, (contentWidth - 8) / 2) : contentWidth;

  useEffect(() => {
    if (segments[0] !== "(tabs)") {
      router.replace("/(tabs)/nav");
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
  const [protectedCoverUriMap, setProtectedCoverUriMap] = useState<
    Record<string, string>
  >({});
  const failedProtectedCoverUrlsRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    trackScreenView("nav_dashboard", {
      dashboard_view: view,
      collection_id: activeCollectionId || undefined,
      source_id: activeSourceId || undefined,
    });
  }, [activeCollectionId, activeSourceId, view]);

  useEffect(() => {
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
  }, []);

  useEffect(() => {
    failedProtectedCoverUrlsRef.current.clear();
  }, [imageAuthToken]);

  const dashboardQuery = useQuery({
    queryKey: ["mobile-nav", "dashboard"],
    queryFn: async () => {
      const [
        subscriptionsResp,
        downloadsResp,
        catalogResp,
        continueResp,
        podcastFeedsResp,
      ] = await Promise.all([
        sourcesApi.listSubscriptions(),
        sourcesApi.listDownloads(),
        apiGet("/api/content/catalog/epub") as Promise<EpubCatalogResponse>,
        apiGet("/api/content/continue") as Promise<ContinueResponse>,
        podcastApi.getSubscriptions().catch(() => [] as PodcastFeed[]),
      ]);

      const subscriptions = Array.isArray(subscriptionsResp?.items)
        ? subscriptionsResp.items
        : [];
      const downloads = Array.isArray(downloadsResp?.items)
        ? downloadsResp.items
        : [];
      const catalogItems = Array.isArray(catalogResp?.items)
        ? catalogResp.items
        : [];
      const continueRecords = Array.isArray(continueResp?.items)
        ? continueResp.items
        : [];
      const podcastFeeds = Array.isArray(podcastFeedsResp)
        ? podcastFeedsResp
        : [];

      const shelfEntries = await Promise.all(
        subscriptions.map(async (sub) => {
          try {
            const shelfResp = await sourcesApi.getShelf(sub.subscription_id);
            return [
              sub.subscription_id,
              Array.isArray(shelfResp?.items) ? shelfResp.items : [],
            ] as const;
          } catch {
            return [sub.subscription_id, []] as const;
          }
        }),
      );

      const epubCoverByItemId: Record<string, string> = {};
      for (const item of catalogItems) {
        if (!item || typeof item !== "object") continue;
        const filename =
          typeof item.filename === "string" && item.filename.trim()
            ? item.filename.trim()
            : "";
        const id =
          typeof item.id === "string" && item.id.trim() ? item.id.trim() : "";
        const thumb =
          typeof item.thumbnail_url === "string" && item.thumbnail_url.trim()
            ? resolveAssetUrl(item.thumbnail_url) || ""
            : "";
        if (thumb) {
          if (filename) {
            epubCoverByItemId[filename] = thumb;
          }
          if (id) {
            epubCoverByItemId[id] = thumb;
          }
        }
      }

      return {
        subscriptions,
        downloads,
        shelfBySubscription: Object.fromEntries(shelfEntries) as Record<
          number,
          SourceShelfItem[]
        >,
        continueRecords,
        podcastFeeds,
        epubCoverByItemId,
      };
    },
    staleTime: 30_000,
  });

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

  const subscriptions = dashboardQuery.data?.subscriptions ?? [];
  const downloads = dashboardQuery.data?.downloads ?? [];
  const shelfBySubscription = dashboardQuery.data?.shelfBySubscription ?? {};
  const continueRecords = dashboardQuery.data?.continueRecords ?? [];
  const podcastFeeds = dashboardQuery.data?.podcastFeeds ?? [];
  const epubCoverByItemId = dashboardQuery.data?.epubCoverByItemId ?? {};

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
                Math.min(100, Math.round(record.progress_percent)),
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

  const isHomeFullyEmpty = isNavFullyEmpty({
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
    if (!shouldShowDiscoverRail) {
      setActiveDiscoverCardKey(null);
    }
  }, [shouldShowDiscoverRail]);

  const discoverQuery = useQuery({
    queryKey: ["mobile-nav", "discover-rail", shouldShowDiscoverRail],
    enabled:
      !dashboardQuery.isLoading &&
      !dashboardQuery.error &&
      view === "home" &&
      shouldShowDiscoverRail,
    queryFn: async () => {
      const [discoverResult, podcastResult] = await Promise.allSettled([
        sourcesApi.discoverSources(undefined, 40),
        podcastApi.getTrending(40),
      ]);

      const data: DiscoverRailData = {
        readingSources: [],
        audiobookSources: [],
        podcastSources: [],
        errorMessage: null,
      };

      const errors: string[] = [];

      if (discoverResult.status === "fulfilled") {
        const items = Array.isArray(discoverResult.value?.items)
          ? discoverResult.value.items
          : [];
        data.readingSources = items.filter(
          (item) => item.source_type === "reading",
        );
        data.audiobookSources = items.filter(
          (item) => item.source_type === "audiobook",
        );
      } else {
        errors.push("Discover sources unavailable");
      }

      if (podcastResult.status === "fulfilled") {
        const trending = Array.isArray(podcastResult.value)
          ? podcastResult.value
          : [];
        data.podcastSources = trending.map((item) => ({
          ...item,
          title: safeTitle(item.title, "Podcast"),
        }));
      } else {
        errors.push("Podcast trending unavailable");
      }

      if (errors.length > 0) {
        data.errorMessage = errors.join(" · ");
      }

      return data;
    },
    staleTime: 60_000,
  });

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
    if (!imageAuthToken || protectedCoverUrls.length === 0) return;

    const pending = protectedCoverUrls.filter(
      (url) =>
        !protectedCoverUriMap[url] &&
        !failedProtectedCoverUrlsRef.current.has(url),
    );
    if (pending.length === 0) return;

    let cancelled = false;
    void (async () => {
      for (const url of pending) {
        const localUri = await cacheProtectedCover(url, imageAuthToken);
        if (!localUri) {
          failedProtectedCoverUrlsRef.current.add(url);
          continue;
        }
        if (cancelled) continue;
        setProtectedCoverUriMap((prev) => {
          if (prev[url] === localUri) return prev;
          return { ...prev, [url]: localUri };
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [imageAuthToken, protectedCoverUriMap, protectedCoverUrls]);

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

  const goHome = () => {
    setView("home");
    setActiveCollectionId(null);
    setActiveSourceId(null);
  };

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

  const goBack = () => {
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
  };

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
      await dashboardQuery.refetch();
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
      await dashboardQuery.refetch();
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
      return [
        {
          id: "reading",
          title: "Immersive Reading",
          description: "Open the chapter list, then enter reading mode.",
          path: `/reading?book_id=${encodeURIComponent(activeSource.itemId)}`,
          icon: BookOpen,
        },
        {
          id: "sentence-study",
          title: "Sentence Mastery",
          description: "Open chapter list and study sentence by sentence.",
          path: `/sentence-study?book_id=${encodeURIComponent(activeSource.itemId)}`,
          icon: Target,
        },
        ...(detail?.resumeSourceId
          ? [
              {
                id: "resume-last",
                title: "Resume Last Chapter",
                description: "Jump directly to your latest studied chapter.",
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

  const loading = dashboardQuery.isLoading;
  const error = dashboardQuery.error;

  return (
    <SafeAreaView
      edges={["top", "left", "right"]}
      className="flex-1 bg-bg-base"
    >
      <View pointerEvents="none" className="absolute inset-0">
        <View
          className="absolute -top-24 -right-20 h-64 w-64 rounded-full"
          style={{ backgroundColor: "rgba(200, 208, 220, 0.08)" }}
        />
        <View
          className="absolute top-40 -left-20 h-56 w-56 rounded-full"
          style={{ backgroundColor: "rgba(59, 130, 246, 0.08)" }}
        />
        <View
          className="absolute bottom-20 right-[-56px] h-56 w-56 rounded-full"
          style={{ backgroundColor: "rgba(142, 142, 147, 0.08)" }}
        />
      </View>

      <ScrollView
        className="flex-1 px-4 pt-2"
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: 120 }}
      >
        {loading ? (
          <View className="bg-bg-surface border border-border-default rounded-2xl p-6 mt-2 flex-row items-center justify-center">
            <ActivityIndicator size="small" color={COLOR_ICON_PRIMARY} />
            <Text className="text-text-muted text-xs ml-3">
              Loading dashboard...
            </Text>
          </View>
        ) : error ? (
          <View className="bg-bg-surface border border-border-default rounded-2xl p-4 mt-2">
            <Text className="text-text-primary font-semibold">
              Dashboard unavailable
            </Text>
            <Text className="text-text-muted text-xs mt-1 leading-5">
              {error instanceof Error ? error.message : "Please retry."}
            </Text>
            <TouchableOpacity
              className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-bg-elevated"
              onPress={() => {
                void dashboardQuery.refetch();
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
              <>
                {isNoHistoryDiscoverRailActive ? (
                  <TouchableOpacity
                    className="mt-2 self-start rounded-full border border-border-default bg-bg-elevated px-3 py-1.5 flex-row items-center"
                    onPress={handleNoHistoryCloseDiscover}
                  >
                    <ArrowLeft size={13} color={COLOR_ICON_MUTED} />
                    <Text className="text-text-secondary text-[11px] font-bold ml-1.5">
                      Back to quick start
                    </Text>
                  </TouchableOpacity>
                ) : null}

                <View className="mb-4 mt-4">
                  <View className="self-start rounded-full border border-border-default bg-bg-elevated px-3 py-1">
                    <Text className="text-text-muted text-[10px] uppercase font-bold">
                      Start Here
                    </Text>
                  </View>
                  <Text className="text-text-primary text-3xl font-bold mt-3">
                    Subscribe and begin.
                  </Text>
                  <Text className="text-text-muted text-xs mt-2">
                    Swipe rows to preview sources and add them in one tap.
                  </Text>
                </View>

                {subscribeError || discoverRail?.errorMessage ? (
                  <View className="mb-3 rounded-2xl border border-semantic-warning/40 bg-semantic-warning/10 px-3 py-2">
                    <Text className="text-semantic-warning text-xs">
                      {subscribeError || discoverRail?.errorMessage}
                    </Text>
                  </View>
                ) : null}

                {discoverQuery.isLoading && discoverRows.length === 0 ? (
                  <View className="rounded-2xl border border-dashed border-border-default bg-bg-elevated px-4 py-8 items-center">
                    <ActivityIndicator
                      size="small"
                      color={COLOR_ICON_PRIMARY}
                    />
                    <Text className="text-text-muted text-xs mt-2">
                      Loading discovery highlights...
                    </Text>
                  </View>
                ) : discoverRows.length > 0 ? (
                  <View className="gap-2">
                    {discoverRows.map((row, rowIndex) => (
                      <ScrollView
                        key={`discover-row-${rowIndex}`}
                        horizontal
                        showsHorizontalScrollIndicator={false}
                        contentContainerStyle={{ paddingRight: 8 }}
                      >
                        {row.map((item, index) => {
                          const tone = withTone(rowIndex + index);
                          const isPodcast = item.sourceType === "podcast";
                          const isSubscribing =
                            subscribePending[item.key] || false;
                          const cardKey = `${item.key}-${rowIndex}-${index}`;
                          const isExpanded = activeDiscoverCardKey === cardKey;
                          const coverUri = resolveRenderCoverUri(
                            item.coverImage,
                          );
                          const imageSource = coverUri
                            ? buildImageSource(coverUri)
                            : null;
                          const canSubscribe =
                            item.payload.kind === "discover"
                              ? true
                              : Boolean(
                                  (item.payload.item.rss_url || "").trim(),
                                );

                          return (
                            <View
                              key={cardKey}
                              className="mr-3 rounded-2xl border border-border-subtle bg-bg-surface overflow-hidden"
                              style={{ width: discoverCardWidth }}
                            >
                              <View
                                className="absolute -right-8 -top-8 h-24 w-24 rounded-full"
                                style={{ backgroundColor: tone.orb }}
                              />

                              <View className="px-3 pt-3 pb-3">
                                <View className="absolute right-3 top-3 rounded-full border border-border-default bg-bg-elevated px-2 py-1">
                                  <Text className="text-text-secondary text-[9px] font-bold uppercase">
                                    {isPodcast ? "Channel" : "Source"}
                                  </Text>
                                </View>

                                {imageSource ? (
                                  <Image
                                    source={imageSource}
                                    resizeMode="cover"
                                    className={
                                      isPodcast
                                        ? "h-14 w-14 rounded-xl"
                                        : "h-20 w-14 rounded-lg"
                                    }
                                  />
                                ) : (
                                  <View
                                    className={
                                      isPodcast
                                        ? "h-14 w-14 rounded-xl bg-bg-elevated items-center justify-center"
                                        : "h-20 w-14 rounded-lg bg-bg-elevated items-center justify-center"
                                    }
                                  >
                                    {item.sourceType === "podcast" ? (
                                      <Radio
                                        size={18}
                                        color={COLOR_ICON_MUTED}
                                      />
                                    ) : item.sourceType === "audiobook" ? (
                                      <Headphones
                                        size={18}
                                        color={COLOR_ICON_MUTED}
                                      />
                                    ) : (
                                      <BookOpen
                                        size={18}
                                        color={COLOR_ICON_MUTED}
                                      />
                                    )}
                                  </View>
                                )}

                                <View className="mt-3 min-h-[72px]">
                                  <Text
                                    className="text-text-muted text-[10px] uppercase font-bold"
                                    numberOfLines={1}
                                  >
                                    {item.subtitle}
                                  </Text>
                                  <Text
                                    className="text-text-primary text-sm font-bold mt-1"
                                    numberOfLines={2}
                                  >
                                    {item.title}
                                  </Text>
                                  <Text
                                    className="text-text-muted text-[11px] mt-1"
                                    numberOfLines={2}
                                  >
                                    {item.meta}
                                  </Text>
                                </View>

                                <TouchableOpacity
                                  className="self-start mt-1 rounded-full border border-border-default bg-bg-elevated px-2.5 py-1"
                                  onPress={() => {
                                    setActiveDiscoverCardKey((prev) =>
                                      prev === cardKey ? null : cardKey,
                                    );
                                  }}
                                >
                                  <Text className="text-text-secondary text-[10px] font-bold uppercase">
                                    {isExpanded ? "Hide details" : "Details"}
                                  </Text>
                                </TouchableOpacity>

                                {isExpanded ? (
                                  <View className="mt-2 rounded-xl border border-border-default bg-bg-elevated px-2.5 py-2">
                                    <Text
                                      className="text-text-muted text-[11px] leading-4"
                                      numberOfLines={3}
                                    >
                                      {item.summary}
                                    </Text>

                                    {item.supports &&
                                    item.supports.length > 0 ? (
                                      <View className="flex-row mt-2">
                                        {item.supports
                                          .slice(0, 2)
                                          .map((mode) => (
                                            <View
                                              key={`${item.key}-${mode}`}
                                              className="mr-1 rounded-full border border-accent-primary/20 bg-accent-primary/10 px-2 py-0.5"
                                            >
                                              <Text className="text-accent-primary text-[9px] font-bold uppercase">
                                                {mode}
                                              </Text>
                                            </View>
                                          ))}
                                      </View>
                                    ) : null}

                                    <TouchableOpacity
                                      className="self-start mt-2 rounded-full border border-border-default bg-bg-surface px-2.5 py-1"
                                      onPress={() => {
                                        if (item.sourceType === "podcast") {
                                          openPath(
                                            PODCAST_SOURCE_ENTRY_PATH,
                                            "discover_details",
                                          );
                                          return;
                                        }
                                        openPath(
                                          `/sources?tab=discover&source_type=${item.sourceType}`,
                                          "discover_details",
                                        );
                                      }}
                                    >
                                      <Text className="text-text-secondary text-[10px] font-bold uppercase">
                                        Open Library
                                      </Text>
                                    </TouchableOpacity>
                                  </View>
                                ) : null}

                                <TouchableOpacity
                                  className="mt-2 self-start rounded-full border border-border-default bg-bg-elevated px-3 py-1.5"
                                  disabled={
                                    !canSubscribe ||
                                    item.isSubscribed ||
                                    isSubscribing
                                  }
                                  onPress={() => {
                                    if (item.payload.kind === "discover") {
                                      void subscribeDiscoverSource(
                                        item.payload.item,
                                      );
                                    } else {
                                      void subscribePodcastSource(
                                        item.payload.item,
                                      );
                                    }
                                  }}
                                >
                                  <Text className="text-text-secondary text-[10px] font-bold uppercase">
                                    {!canSubscribe
                                      ? "Unavailable"
                                      : item.isSubscribed
                                        ? "Subscribed"
                                        : isSubscribing
                                          ? "Subscribing"
                                          : item.payload.kind === "podcast"
                                            ? "Follow"
                                            : "Subscribe"}
                                  </Text>
                                </TouchableOpacity>
                              </View>
                            </View>
                          );
                        })}
                      </ScrollView>
                    ))}
                  </View>
                ) : (
                  <View className="rounded-2xl border border-dashed border-border-default bg-bg-elevated px-4 py-8 items-center">
                    <Text className="text-text-muted text-xs text-center">
                      No sources available right now. Please refresh and try
                      again.
                    </Text>
                  </View>
                )}
              </>
            ) : (
              <>
                <View className="mb-5 mt-3">
                  <View className="self-start rounded-full border border-border-default bg-bg-elevated px-3 py-1">
                    <Text className="text-text-muted text-[10px] uppercase font-bold">
                      Continue Learning
                    </Text>
                  </View>
                  <Text className="text-text-primary text-3xl font-bold mt-3">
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

                <View className="gap-2.5">
                  {collections.map((collection) => {
                    const Icon = collection.icon;
                    const sourceList = collectionSources[collection.id];

                    return (
                      <TouchableOpacity
                        key={collection.id}
                        className="bg-bg-surface/95 rounded-[26px] px-4 py-4 border border-border-subtle"
                        onPress={() => openCollection(collection.id)}
                      >
                        <View className="flex-row items-center justify-between">
                          <View className="flex-1 pr-3">
                            <View className="flex-row items-center mb-1.5">
                              <View className="w-9 h-9 rounded-xl bg-accent-primary/15 items-center justify-center mr-2.5">
                                <Icon size={16} color={COLOR_ICON_PRIMARY} />
                              </View>
                              <Text
                                className="text-text-primary text-base font-semibold"
                                numberOfLines={1}
                              >
                                {collection.title}
                              </Text>
                            </View>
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
                              <ArrowRight size={12} color={COLOR_ICON_SUBTLE} />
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
              <View className="bg-bg-surface border border-border-default rounded-2xl p-4 mt-4">
                <Text className="text-text-primary font-semibold">
                  No sources yet
                </Text>
                <Text className="text-text-muted text-xs mt-1 leading-5">
                  Open Source Library to subscribe or download this collection.
                </Text>
                <TouchableOpacity
                  className="self-start mt-3 px-3 py-2 rounded-lg border border-border-default bg-bg-elevated"
                  onPress={() =>
                    openPath("/sources?tab=library", "collection_empty")
                  }
                >
                  <Text className="text-text-secondary text-[11px] font-bold uppercase">
                    Open Source Library
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View className="flex-row flex-wrap -mx-1 mt-4">
                {collectionSources[activeCollectionId].map((source) => (
                  <View
                    key={source.id}
                    className="px-1 mb-2"
                    style={{ width: sourceCardWidth + 8 }}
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
              onPress={goBack}
            >
              <ArrowLeft size={14} color={COLOR_ICON_MUTED} />
              <Text className="text-text-secondary text-xs font-bold uppercase ml-1.5">
                Back to Sources
              </Text>
            </TouchableOpacity>

            <View className="bg-bg-surface border border-border-default rounded-2xl p-4 mb-6">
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
                <View className="self-start rounded-full border border-border-default bg-bg-elevated px-2.5 py-1">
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
