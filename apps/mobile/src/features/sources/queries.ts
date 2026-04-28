import { useQuery } from "@tanstack/react-query";
import { sourcesApi } from "@lumoralingo/api";

const SOURCE_QUERY_TIMEOUT_MS = 12_000;

export function withSourceQueryTimeout<T>(
  request: Promise<T>,
  timeoutMs = SOURCE_QUERY_TIMEOUT_MS,
  label = "Source request",
): Promise<T> {
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timeoutId = setTimeout(() => {
      reject(new Error(`${label} timed out after ${timeoutMs}ms`));
    }, timeoutMs);
  });

  return Promise.race([request, timeout]).finally(() => {
    if (timeoutId !== undefined) {
      clearTimeout(timeoutId);
    }
  });
}

export const mobileSourcesQueryKeys = {
  base: (cacheScopeKey: string) => ["mobile-sources", cacheScopeKey] as const,
  subscriptions: (cacheScopeKey: string) =>
    [...mobileSourcesQueryKeys.base(cacheScopeKey), "subscriptions"] as const,
  downloads: (cacheScopeKey: string) =>
    [...mobileSourcesQueryKeys.base(cacheScopeKey), "downloads"] as const,
  discover: (cacheScopeKey: string, query: string) =>
    [...mobileSourcesQueryKeys.base(cacheScopeKey), "discover", query.trim()] as const,
  podcastDetail: (cacheScopeKey: string, sourceId: string | null) =>
    [...mobileSourcesQueryKeys.base(cacheScopeKey), "podcast-detail", sourceId] as const,
  shelf: (
    cacheScopeKey: string,
    subscriptionId: number | null,
    includeCover?: boolean,
  ) => {
    const baseKey = [
      ...mobileSourcesQueryKeys.base(cacheScopeKey),
      "shelf",
      subscriptionId,
    ] as const;
    if (includeCover === undefined) {
      return baseKey;
    }
    return [
      ...baseKey,
      includeCover ? "with-cover" : "lightweight",
    ] as const;
  },
};

export type PodcastSourceDetail = {
  rss_url?: string;
  website_url?: string;
  author?: string;
  category?: string;
};

export function useSourceSubscriptionsQuery(cacheScopeKey: string) {
  return useQuery({
    queryKey: mobileSourcesQueryKeys.subscriptions(cacheScopeKey),
    queryFn: () =>
      withSourceQueryTimeout(
        sourcesApi.listSubscriptions(),
        SOURCE_QUERY_TIMEOUT_MS,
        "Source subscriptions",
      ),
    retry: false,
  });
}

export function useSourceDownloadsQuery(cacheScopeKey: string) {
  return useQuery({
    queryKey: mobileSourcesQueryKeys.downloads(cacheScopeKey),
    queryFn: () =>
      withSourceQueryTimeout(
        sourcesApi.listDownloads(),
        SOURCE_QUERY_TIMEOUT_MS,
        "Source downloads",
      ),
    retry: false,
  });
}

export function useSourceDiscoverQuery(
  cacheScopeKey: string,
  query: string,
  enabled = true,
) {
  const normalizedQuery = query.trim();
  return useQuery({
    queryKey: mobileSourcesQueryKeys.discover(cacheScopeKey, normalizedQuery),
    queryFn: () =>
      withSourceQueryTimeout(
        sourcesApi.discoverSources(normalizedQuery || undefined),
        SOURCE_QUERY_TIMEOUT_MS,
        "Discover sources",
      ),
    enabled,
    retry: false,
  });
}

export function useSourceShelfQuery(
  cacheScopeKey: string,
  subscriptionId: number | null,
  options?: { includeCover?: boolean; enabled?: boolean },
) {
  const includeCover = options?.includeCover === true;
  return useQuery({
    queryKey: mobileSourcesQueryKeys.shelf(
      cacheScopeKey,
      subscriptionId,
      includeCover,
    ),
    queryFn: () =>
      withSourceQueryTimeout(
        sourcesApi.getShelf(subscriptionId as number, { includeCover }),
        SOURCE_QUERY_TIMEOUT_MS,
        "Source shelf",
      ),
    enabled: subscriptionId !== null && (options?.enabled ?? true),
    retry: false,
  });
}

export function usePodcastSourceDetailQuery(
  cacheScopeKey: string,
  sourceType: string | undefined,
  sourceId: string | undefined,
) {
  return useQuery({
    queryKey: mobileSourcesQueryKeys.podcastDetail(cacheScopeKey, sourceId ?? null),
    queryFn: async (): Promise<PodcastSourceDetail | null> => {
      const response = await withSourceQueryTimeout(
        sourcesApi.getDiscoverSourceDetail(sourceId as string),
        SOURCE_QUERY_TIMEOUT_MS,
        "Podcast source detail",
      );
      return (response?.source?.detail_json || null) as PodcastSourceDetail | null;
    },
    enabled: sourceType === "podcast" && !!sourceId,
    retry: false,
  });
}
