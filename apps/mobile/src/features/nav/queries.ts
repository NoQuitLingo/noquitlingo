import { useQuery } from "@tanstack/react-query";
import {
  apiGet,
  podcastApi,
  sourcesApi,
  type ItunesSearchResult,
  type PodcastFeed,
  type SourceDiscoverItem,
  type SourceDownloadItem,
  type SourceShelfItem,
  type SourceSummaryResponse,
  type SourceSubscriptionItem,
} from "@lumoralingo/api";
import { resolveAssetUrl, safeTitle } from "../../utils/navHelpers";

type ContinueApiItem = {
  id: string;
  source_type: "epub" | "podcast" | "audiobook" | "comic";
  content_id: string;
  source_id?: string;
  mode:
    | "reading"
    | "sentence_study"
    | "podcast_normal"
    | "podcast_intensive"
    | "audiobook_casual"
    | "audiobook_timeline"
    | "visual_reading";
  title: string;
  subtitle?: string;
  chapter_title?: string | null;
  cover_image_url?: string | null;
  progress_percent?: number | null;
  native_progress_label?: string | null;
  updated_at?: string | null;
  path: string;
  source_collection_id?: "reading" | "podcast" | "audiobook" | "visual-reading";
  source_card_id?: string;
};

type ContinueResponse = {
  items?: ContinueApiItem[];
};

type EpubCatalogItem = {
  id?: string;
  filename?: string;
  thumbnail_url?: string | null;
  index_status?: string | null;
  source_format?: string | null;
};

type EpubCatalogResponse = {
  items?: EpubCatalogItem[];
};

type ComicCatalogItem = {
  id?: string;
  filename?: string;
  title?: string;
  format?: string;
  page_count?: number;
  thumbnail_url?: string | null;
  metadata?: Record<string, unknown> | null;
};

type ComicCatalogResponse = {
  items?: ComicCatalogItem[];
};

export type MobileNavDashboardData = {
  subscriptions: SourceSubscriptionItem[];
  downloads: SourceDownloadItem[];
  shelfBySubscription: Record<number, SourceShelfItem[]>;
  continueRecords: ContinueApiItem[];
  podcastFeeds: PodcastFeed[];
  epubCoverByItemId: Record<string, string>;
  epubCatalogMetaByItemId: Record<
    string,
    {
      coverImage?: string;
      indexStatus?: string | null;
      sourceFormat?: string | null;
    }
  >;
  comicCatalogItems: ComicCatalogItem[];
};

export type MobileNavSourceData = Omit<
  MobileNavDashboardData,
  "continueRecords"
>;

export type MobileNavDiscoverRailData = {
  readingSources: SourceDiscoverItem[];
  audiobookSources: SourceDiscoverItem[];
  podcastSources: ItunesSearchResult[];
  errorMessage: string | null;
};

export type MobileNavSourceSummary = SourceSummaryResponse;

const SOURCE_DATA_QUERY_VERSION = "source-data-v2";

export const mobileNavQueryKeys = {
  base: (cacheScopeKey: string) => ["mobile-nav", cacheScopeKey] as const,
  continue: (cacheScopeKey: string) =>
    [...mobileNavQueryKeys.base(cacheScopeKey), "continue"] as const,
  sourceSummary: (cacheScopeKey: string) =>
    [...mobileNavQueryKeys.base(cacheScopeKey), "source-summary"] as const,
  sources: (cacheScopeKey: string) =>
    [
      ...mobileNavQueryKeys.base(cacheScopeKey),
      "sources",
      SOURCE_DATA_QUERY_VERSION,
    ] as const,
  dashboard: (cacheScopeKey: string) =>
    [...mobileNavQueryKeys.base(cacheScopeKey), "dashboard"] as const,
  discoverRail: (cacheScopeKey: string, enabled: boolean) =>
    [
      ...mobileNavQueryKeys.base(cacheScopeKey),
      "discover-rail",
      enabled,
    ] as const,
};

const PENDING_NAV_SCOPE_KEY = "pending-scope";

const usesSubscriptionShelf = (sourceType: string | undefined) =>
  sourceType === "reading" || sourceType === "audiobook";

export async function fetchMobileNavContinueRecords(): Promise<
  ContinueApiItem[]
> {
  const continueResp = (await apiGet(
    "/api/content/continue",
  )) as ContinueResponse;

  return Array.isArray(continueResp?.items) ? continueResp.items : [];
}

export async function fetchMobileNavSourceSummary(): Promise<MobileNavSourceSummary> {
  return sourcesApi.getSourceSummary();
}

export async function fetchMobileNavSourceData(): Promise<MobileNavSourceData> {
  const [subscriptionsResp, downloadsResp, catalogResp, comicCatalogResp, podcastFeedsResp] =
    await Promise.all([
      sourcesApi.listSubscriptions(),
      sourcesApi.listDownloads(),
      apiGet("/api/content/catalog/epub") as Promise<EpubCatalogResponse>,
      apiGet("/api/content/catalog/comic") as Promise<ComicCatalogResponse>,
      podcastApi.getSubscriptions().catch(() => [] as PodcastFeed[]),
    ]);

  const subscriptions = Array.isArray(subscriptionsResp?.items)
    ? subscriptionsResp.items
    : [];
  const downloads = Array.isArray(downloadsResp?.items)
    ? downloadsResp.items
    : [];
  const catalogItems = Array.isArray(catalogResp?.items) ? catalogResp.items : [];
  const comicCatalogItems = Array.isArray(comicCatalogResp?.items)
    ? comicCatalogResp.items
    : [];
  const podcastFeeds = Array.isArray(podcastFeedsResp) ? podcastFeedsResp : [];

  const shelfEntries = await Promise.all(
    subscriptions
      .filter((sub) => usesSubscriptionShelf(sub.source_type))
      .map(async (sub) => {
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
  const epubCatalogMetaByItemId: MobileNavSourceData["epubCatalogMetaByItemId"] =
    {};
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
    const meta = {
      ...(thumb ? { coverImage: thumb } : {}),
      indexStatus:
        typeof item.index_status === "string" ? item.index_status : null,
      sourceFormat:
        typeof item.source_format === "string" ? item.source_format : null,
    };
    if (filename) {
      epubCatalogMetaByItemId[filename] = meta;
    }
    if (id) {
      epubCatalogMetaByItemId[id] = meta;
    }
  }

  return {
    subscriptions,
    downloads,
    shelfBySubscription: Object.fromEntries(shelfEntries) as Record<
      number,
      SourceShelfItem[]
    >,
    podcastFeeds,
    epubCoverByItemId,
    epubCatalogMetaByItemId,
    comicCatalogItems,
  };
}

export async function fetchMobileNavDashboardData(): Promise<
  MobileNavDashboardData
> {
  const [sourceData, continueRecords] = await Promise.all([
    fetchMobileNavSourceData(),
    fetchMobileNavContinueRecords(),
  ]);

  return {
    ...sourceData,
    continueRecords,
  };
}

export function useMobileNavContinueQuery(cacheScopeKey: string | null) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;

  return useQuery({
    queryKey: mobileNavQueryKeys.continue(effectiveScopeKey),
    enabled: Boolean(cacheScopeKey),
    queryFn: fetchMobileNavContinueRecords,
    staleTime: 5_000,
  });
}

export function useMobileNavSourceSummaryQuery(cacheScopeKey: string | null) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;

  return useQuery({
    queryKey: mobileNavQueryKeys.sourceSummary(effectiveScopeKey),
    enabled: Boolean(cacheScopeKey),
    queryFn: fetchMobileNavSourceSummary,
    staleTime: 60_000,
  });
}

export function useMobileNavSourcesQuery(
  cacheScopeKey: string | null,
  enabled = true,
) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;

  return useQuery({
    queryKey: mobileNavQueryKeys.sources(effectiveScopeKey),
    enabled: Boolean(cacheScopeKey) && enabled,
    queryFn: fetchMobileNavSourceData,
    staleTime: 60_000,
  });
}

export function useMobileNavDashboardQuery(cacheScopeKey: string | null) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;

  return useQuery({
    queryKey: mobileNavQueryKeys.dashboard(effectiveScopeKey),
    enabled: Boolean(cacheScopeKey),
    queryFn: fetchMobileNavDashboardData,
    staleTime: 30_000,
  });
}

export function useMobileNavDiscoverRailQuery(
  cacheScopeKey: string | null,
  enabled: boolean,
) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;

  return useQuery({
    queryKey: mobileNavQueryKeys.discoverRail(effectiveScopeKey, enabled),
    enabled: Boolean(cacheScopeKey) && enabled,
    queryFn: async (): Promise<MobileNavDiscoverRailData> => {
      const [discoverResult, podcastResult] = await Promise.allSettled([
        sourcesApi.discoverSources(undefined, 40),
        podcastApi.getTrending(40),
      ]);

      const data: MobileNavDiscoverRailData = {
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
        data.readingSources = items.filter((item) => item.source_type === "reading");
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
}
