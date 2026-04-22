import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  podcastApi,
  ItunesSearchResult,
  PodcastFeed,
  FeedDetailResponse,
  apiPost,
} from "@lumoralingo/api";

export interface UsePodcastSearchOptions {
  limit?: number;
}

export const podcastQueryKeys = {
  all: () => ["podcast"] as const,
  search: (query: string, limit?: number) =>
    ["podcast", "search", query, limit ?? null] as const,
  trending: (limit: number) => ["podcast", "trending", limit] as const,
  subscriptions: () => ["podcast", "subscriptions"] as const,
  feedBase: (feedId: number) => ["podcast", "feed", feedId] as const,
  feed: (feedId: number, query: string, limit: number) =>
    ["podcast", "feed", feedId, { query, limit }] as const,
  favoriteIds: () => ["podcast", "favorites", "ids"] as const,
  favoritesBase: () => ["podcast", "favorites"] as const,
  favorites: (limit: number, offset: number) =>
    ["podcast", "favorites", limit, offset] as const,
  preview: (rssUrl: string) => ["podcast", "preview", rssUrl] as const,
};

export function usePodcastSearch(
  query: string,
  options: UsePodcastSearchOptions = {},
) {
  const q = useQuery({
    queryKey: podcastQueryKeys.search(query, options.limit),
    queryFn: () => podcastApi.search(query, options.limit),
    enabled: !!query,
  });

  return {
    results: q.data || [],
    isLoading: q.isLoading,
    error: q.error ? (q.error as Error).message : null,
  };
}

export function useTrendingPodcasts(limit = 10) {
  const q = useQuery({
    queryKey: podcastQueryKeys.trending(limit),
    queryFn: () => podcastApi.getTrending(limit),
  });

  return {
    trending: q.data || [],
    isLoading: q.isLoading,
    error: q.error ? (q.error as Error).message : null,
  };
}

export function useSubscriptions() {
  const q = useQuery({
    queryKey: podcastQueryKeys.subscriptions(),
    queryFn: () => podcastApi.getSubscriptions(),
  });

  return {
    feeds: q.data || [],
    isLoading: q.isLoading,
    error: q.error ? (q.error as Error).message : null,
    refetch: q.refetch,
  };
}

export function usePodcastFeed(feedId: number, limit = 20) {
  const q = useQuery({
    queryKey: podcastQueryKeys.feed(feedId, "", limit),
    queryFn: () => podcastApi.getFeed(feedId, limit),
    enabled: !!feedId,
  });

  return {
    data: q.data,
    isLoading: q.isLoading,
    isFetching: q.isFetching,
    error: q.error ? (q.error as Error).message : null,
    refetch: q.refetch,
  };
}

export function usePodcastFeedDetailQuery(
  feedId: number,
  query: string,
  limit = 20,
) {
  const normalizedQuery = query.trim();
  const q = useInfiniteQuery({
    queryKey: podcastQueryKeys.feed(feedId, normalizedQuery, limit),
    queryFn: ({ pageParam = 0 }) =>
      podcastApi.getFeed(feedId, limit, pageParam, normalizedQuery),
    enabled: !!feedId,
    initialPageParam: 0,
    getNextPageParam: (lastPage, allPages) => {
      const loadedCount = allPages.reduce(
        (total, page) => total + page.episodes.length,
        0,
      );
      const totalEpisodes = lastPage.total_episodes || loadedCount;
      return loadedCount < totalEpisodes ? loadedCount : undefined;
    },
  });

  const pages = q.data?.pages ?? [];
  const firstPage = pages[0];
  const episodes = pages.flatMap((page) => page.episodes ?? []);
  const totalEpisodes =
    pages.length > 0
      ? pages[pages.length - 1]?.total_episodes || episodes.length
      : 0;

  const data = firstPage
    ? ({
        ...firstPage,
        episodes,
        total_episodes: totalEpisodes,
      } satisfies FeedDetailResponse)
    : undefined;

  return {
    data,
    isLoading: q.isLoading,
    isFetching: q.isFetching,
    isFetchingNextPage: q.isFetchingNextPage,
    hasNextPage: q.hasNextPage,
    error: q.error ? (q.error as Error).message : null,
    refetch: q.refetch,
    fetchNextPage: q.fetchNextPage,
  };
}

export function useFavoriteEpisodeIds() {
  const q = useQuery({
    queryKey: podcastQueryKeys.favoriteIds(),
    queryFn: () => podcastApi.getFavoriteEpisodeIds(),
  });

  return {
    ids: q.data || [],
    isLoading: q.isLoading,
    error: q.error ? (q.error as Error).message : null,
    refetch: q.refetch,
  };
}

export function usePodcastFavorites(limit = 100, offset = 0) {
  const q = useQuery({
    queryKey: podcastQueryKeys.favorites(limit, offset),
    queryFn: () => podcastApi.getFavorites(limit, offset),
  });

  return {
    items: q.data || [],
    isLoading: q.isLoading,
    error: q.error ? (q.error as Error).message : null,
    refetch: q.refetch,
  };
}

export function usePodcastPreview(rssUrl: string) {
  const q = useQuery({
    queryKey: podcastQueryKeys.preview(rssUrl),
    queryFn: () => apiPost("/api/podcast/preview", { rss_url: rssUrl }),
    enabled: !!rssUrl,
  });

  return {
    data: q.data,
    isLoading: q.isLoading,
    error: q.error ? (q.error as Error).message : null,
  };
}

export function usePodcastMutations() {
  const queryClient = useQueryClient();

  const subscribeMutation = useMutation({
    mutationFn: (rssUrl: string) => podcastApi.subscribe(rssUrl),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: podcastQueryKeys.subscriptions() });
    },
  });

  const unsubscribeMutation = useMutation({
    mutationFn: (feedId: number) => podcastApi.unsubscribe(feedId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: podcastQueryKeys.subscriptions() });
    },
  });

  const addFavoriteMutation = useMutation({
    mutationFn: (episodeId: number) => podcastApi.addFavoriteEpisode(episodeId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: podcastQueryKeys.favoritesBase() });
    },
  });

  const removeFavoriteMutation = useMutation({
    mutationFn: (episodeId: number) =>
      podcastApi.removeFavoriteEpisode(episodeId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: podcastQueryKeys.favoritesBase() });
    },
  });

  return {
    subscribe: subscribeMutation.mutateAsync,
    unsubscribe: unsubscribeMutation.mutateAsync,
    addFavorite: addFavoriteMutation.mutateAsync,
    removeFavorite: removeFavoriteMutation.mutateAsync,
    isSubscribing: subscribeMutation.isPending,
    isAddingFavorite: addFavoriteMutation.isPending,
    isRemovingFavorite: removeFavoriteMutation.isPending,
  };
}
