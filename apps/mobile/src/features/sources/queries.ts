import { useQuery } from "@tanstack/react-query";
import { sourcesApi } from "@lumoralingo/api";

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
  shelf: (cacheScopeKey: string, subscriptionId: number | null) =>
    [...mobileSourcesQueryKeys.base(cacheScopeKey), "shelf", subscriptionId] as const,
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
    queryFn: () => sourcesApi.listSubscriptions(),
  });
}

export function useSourceDownloadsQuery(cacheScopeKey: string) {
  return useQuery({
    queryKey: mobileSourcesQueryKeys.downloads(cacheScopeKey),
    queryFn: () => sourcesApi.listDownloads(),
  });
}

export function useSourceDiscoverQuery(cacheScopeKey: string, query: string) {
  const normalizedQuery = query.trim();
  return useQuery({
    queryKey: mobileSourcesQueryKeys.discover(cacheScopeKey, normalizedQuery),
    queryFn: () => sourcesApi.discoverSources(normalizedQuery || undefined),
  });
}

export function useSourceShelfQuery(
  cacheScopeKey: string,
  subscriptionId: number | null,
) {
  return useQuery({
    queryKey: mobileSourcesQueryKeys.shelf(cacheScopeKey, subscriptionId),
    queryFn: () => sourcesApi.getShelf(subscriptionId as number),
    enabled: subscriptionId !== null,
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
      const response = await sourcesApi.getDiscoverSourceDetail(sourceId as string);
      return (response?.source?.detail_json || null) as PodcastSourceDetail | null;
    },
    enabled: sourceType === "podcast" && !!sourceId,
  });
}
