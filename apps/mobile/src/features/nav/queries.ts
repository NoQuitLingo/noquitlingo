import { useQuery } from "@tanstack/react-query";
import {
  apiGet,
  podcastApi,
  sourcesApi,
  type PodcastFeed,
  type SourceDownloadItem,
  type SourceSummaryResponse,
} from "@lumoralingo/api";
import { resolveAssetUrl } from "../../utils/navHelpers";
import type { CollectionId } from "./navTypes";

type ContinueApiItem = {
  id: string;
  source_type: "epub" | "podcast" | "audiobook" | "comic" | "pdf";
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

export type MobileNavSourceData = {
  downloads: SourceDownloadItem[];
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
  pdfCatalogItems: ComicCatalogItem[];
  sourceSummary: SourceSummaryResponse | null;
};

export type MobileNavSourceSummary = SourceSummaryResponse;

const COLLECTION_DETAIL_PREVIEW_LIMIT = 5000;

export const mobileNavQueryKeys = {
  base: (cacheScopeKey: string) => ["mobile-nav", cacheScopeKey] as const,
  continue: (cacheScopeKey: string) =>
    [...mobileNavQueryKeys.base(cacheScopeKey), "continue"] as const,
  sourceSummary: (cacheScopeKey: string) =>
    [...mobileNavQueryKeys.base(cacheScopeKey), "source-summary"] as const,
  collectionSources: (cacheScopeKey: string, collectionId: CollectionId | null) =>
    [
      ...mobileNavQueryKeys.base(cacheScopeKey),
      "collection-sources",
      "source-data-v2",
      collectionId ?? "none",
    ] as const,
};

const PENDING_NAV_SCOPE_KEY = "pending-scope";

const emptyMobileNavSourceData = (): MobileNavSourceData => ({
  downloads: [],
  podcastFeeds: [],
  epubCoverByItemId: {},
  epubCatalogMetaByItemId: {},
  comicCatalogItems: [],
  pdfCatalogItems: [],
  sourceSummary: null,
});

const buildEpubCatalogMaps = (catalogItems: EpubCatalogItem[]) => {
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

  return { epubCoverByItemId, epubCatalogMetaByItemId };
};

export async function fetchMobileNavContinueRecords(): Promise<
  ContinueApiItem[]
> {
  const continueResp = (await apiGet(
    "/api/content/continue",
  )) as ContinueResponse;

  return Array.isArray(continueResp?.items) ? continueResp.items : [];
}

export async function fetchMobileNavSourceSummary(): Promise<MobileNavSourceSummary> {
  return sourcesApi.getSourceSummary({ previewLimit: 12 });
}

export async function fetchMobileNavCollectionSourceData(
  collectionId: CollectionId,
): Promise<MobileNavSourceData> {
  if (collectionId === "visual-reading") {
    const [comicCatalogResp, pdfCatalogResp] = await Promise.all([
      apiGet("/api/content/catalog/comic").catch(() => ({ items: [] })),
      apiGet("/api/content/catalog/pdf").catch(() => ({ items: [] })),
    ]) as [ComicCatalogResponse, ComicCatalogResponse];
    return {
      ...emptyMobileNavSourceData(),
      comicCatalogItems: Array.isArray(comicCatalogResp?.items)
        ? comicCatalogResp.items
        : [],
      pdfCatalogItems: Array.isArray(pdfCatalogResp?.items)
        ? pdfCatalogResp.items
        : [],
    };
  }

  if (collectionId === "podcast") {
    const podcastFeedsResp = await podcastApi
      .getSubscriptions()
      .catch(() => [] as PodcastFeed[]);
    return {
      ...emptyMobileNavSourceData(),
      podcastFeeds: Array.isArray(podcastFeedsResp) ? podcastFeedsResp : [],
    };
  }

  const summaryPromise = sourcesApi.getSourceSummary({
    collection: collectionId,
    previewLimit: COLLECTION_DETAIL_PREVIEW_LIMIT,
  });

  if (collectionId === "audiobook") {
    const sourceSummary = await summaryPromise;
    return {
      ...emptyMobileNavSourceData(),
      sourceSummary,
    };
  }

  const [sourceSummary, catalogResp] = await Promise.all([
    summaryPromise,
    apiGet("/api/content/catalog/epub") as Promise<EpubCatalogResponse>,
  ]);
  const catalogItems = Array.isArray(catalogResp?.items) ? catalogResp.items : [];
  const { epubCoverByItemId, epubCatalogMetaByItemId } =
    buildEpubCatalogMaps(catalogItems);

  return {
    ...emptyMobileNavSourceData(),
    sourceSummary,
    epubCoverByItemId,
    epubCatalogMetaByItemId,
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

export function useMobileNavCollectionSourcesQuery(
  cacheScopeKey: string | null,
  collectionId: CollectionId | null,
  enabled = true,
) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;

  return useQuery({
    queryKey: mobileNavQueryKeys.collectionSources(
      effectiveScopeKey,
      collectionId,
    ),
    enabled: Boolean(cacheScopeKey && collectionId && enabled),
    queryFn: () => fetchMobileNavCollectionSourceData(collectionId as CollectionId),
    staleTime: 60_000,
  });
}
