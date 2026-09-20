import {
  apiGet,
  authFetch,
  podcastApi,
  sourcesApi,
  type PodcastFeed,
  type SourceSummaryResponse,
} from "@lumoralingo/api";
import type { CollectionId } from "./navTypes";
import {
  podcastQueryKeys,
  useClientReadInfiniteQuery,
  useClientReadQuery,
} from "@lumoralingo/shared";
import {
  navigationContinueResource,
  navigationSummaryResource,
  podcastSubscriptionsResource,
  sourceLibraryPageResource,
  type CachedSourceLibraryPage,
} from "@lumoralingo/shared/client-cache";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { useI18n } from "@lumoralingo/i18n/react";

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

export type MobileNavSourceData = {
  podcastFeeds: PodcastFeed[];
  sourceSummary: SourceSummaryResponse | null;
};

export type MobileNavSourceSummary = SourceSummaryResponse;

const COLLECTION_DETAIL_PREVIEW_LIMIT = 5000;
export const MOBILE_NAV_READING_PAGE_SIZE = 36;
export const MOBILE_NAV_READING_SOURCE_ID = "builtin:reading:local";

export type MobileNavReadingSourcePage = CachedSourceLibraryPage;

export const mobileNavQueryKeys = {
  base: (cacheScopeKey: string) => ["mobile-nav", cacheScopeKey] as const,
  continue: (cacheScopeKey: string) =>
    [...mobileNavQueryKeys.base(cacheScopeKey), "continue"] as const,
  sourceSummary: (cacheScopeKey: string) =>
    [...mobileNavQueryKeys.base(cacheScopeKey), "source-summary"] as const,
  collectionSources: (
    cacheScopeKey: string,
    collectionId: CollectionId | null,
  ) =>
    [
      ...mobileNavQueryKeys.base(cacheScopeKey),
      "collection-sources",
      "source-data-v2",
      collectionId ?? "none",
    ] as const,
  readingSourcePages: (cacheScopeKey: string) =>
    [
      ...mobileNavQueryKeys.base(cacheScopeKey),
      "collection-sources",
      "local-library-v1",
      "reading",
    ] as const,
};

const PENDING_NAV_SCOPE_KEY = "pending-scope";

const emptyMobileNavSourceData = (): MobileNavSourceData => ({
  podcastFeeds: [],
  sourceSummary: null,
});

export async function fetchMobileNavContinueRecords(): Promise<
  ContinueApiItem[]
> {
  const continueResp = (await apiGet(
    "/api/content/continue?limit=20",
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
    const sourceSummary = await sourcesApi.getSourceSummary({
      collection: "visual-reading",
      previewLimit: COLLECTION_DETAIL_PREVIEW_LIMIT,
    });
    return {
      ...emptyMobileNavSourceData(),
      sourceSummary,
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

  return {
    ...emptyMobileNavSourceData(),
    sourceSummary: await summaryPromise,
  };
}

export function useMobileNavContinueQuery(cacheScopeKey: string | null) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;
  const { locale } = useI18n();
  const query = useClientReadQuery({
    cache: getMobileClientCache(),
    resource: navigationContinueResource(authFetch, { locale }),
    queryKey: mobileNavQueryKeys.continue(effectiveScopeKey),
    enabled: Boolean(cacheScopeKey),
  });
  return { ...query, data: query.data?.items };
}

export function useMobileNavSourceSummaryQuery(cacheScopeKey: string | null) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;
  const { locale } = useI18n();
  return useClientReadQuery({
    cache: getMobileClientCache(),
    resource: navigationSummaryResource(authFetch, {
      previewLimit: 12,
      locale,
    }),
    queryKey: mobileNavQueryKeys.sourceSummary(effectiveScopeKey),
    enabled: Boolean(cacheScopeKey),
  });
}

export function useMobileNavCollectionSourcesQuery(
  cacheScopeKey: string | null,
  collectionId: CollectionId | null,
  enabled = true,
) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;

  const { locale } = useI18n();
  const canRead = Boolean(
    cacheScopeKey && collectionId && collectionId !== "reading" && enabled,
  );
  const cache = getMobileClientCache();
  const queryKey = mobileNavQueryKeys.collectionSources(
    effectiveScopeKey,
    collectionId,
  );
  const podcast = useClientReadQuery({
    cache,
    queryKey: podcastQueryKeys.subscriptions(cacheScopeKey),
    resource: podcastSubscriptionsResource(authFetch, locale),
    enabled: canRead && collectionId === "podcast",
  });
  const summary = useClientReadQuery({
    cache,
    queryKey,
    resource: navigationSummaryResource(authFetch, {
      collection: collectionId ?? "audiobook",
      previewLimit: COLLECTION_DETAIL_PREVIEW_LIMIT,
      locale,
    }),
    enabled: canRead && collectionId !== "podcast",
  });
  return collectionId === "podcast"
    ? {
        ...podcast,
        data: podcast.data
          ? { podcastFeeds: podcast.data, sourceSummary: null }
          : undefined,
      }
    : {
        ...summary,
        data: summary.data
          ? { podcastFeeds: [], sourceSummary: summary.data }
          : undefined,
      };
}

export function useMobileNavReadingSourcesQuery(
  cacheScopeKey: string | null,
  enabled = true,
) {
  const effectiveScopeKey = cacheScopeKey ?? PENDING_NAV_SCOPE_KEY;
  const { locale } = useI18n();
  return useClientReadInfiniteQuery({
    cache: getMobileClientCache(),
    queryKey: mobileNavQueryKeys.readingSourcePages(effectiveScopeKey),
    enabled: Boolean(cacheScopeKey && enabled),
    initialPageParam: 0,
    resource: ({ pageParam, index, revision }) =>
      sourceLibraryPageResource(authFetch, {
        sourceId: MOBILE_NAV_READING_SOURCE_ID,
        pageSize: MOBILE_NAV_READING_PAGE_SIZE,
        offset: pageParam,
        index,
        revision,
        locale,
      }),
    getNextPageParam: (lastPage) => {
      const itemCount = lastPage.source?.items.length ?? 0;
      if (!lastPage.source?.has_more_items || itemCount === 0) {
        return undefined;
      }
      return lastPage.offset + itemCount;
    },
  });
}
