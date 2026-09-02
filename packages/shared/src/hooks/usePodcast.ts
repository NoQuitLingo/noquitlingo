import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import {
  ApiError,
  podcastApi,
  PodcastFeed,
  FeedDetailResponse,
  apiPost,
  type PodcastEpisodeProgressFilter,
} from "@lumoralingo/api";
import { podcastActivity } from "../currentActivity/domains/podcast";

export interface PodcastQueryScopeOptions {
  scopeKey?: string | null;
  enabled?: boolean;
}

export interface PodcastFeedDetailQueryOptions extends PodcastQueryScopeOptions {
  progressFilter?: PodcastEpisodeProgressFilter;
}

export interface UsePodcastSearchOptions extends PodcastQueryScopeOptions {
  limit?: number;
  category?: string | null;
}

const defaultPodcastScopeKey = "default";

const normalizePodcastScopeKey = (scopeKey?: string | null) =>
  scopeKey?.trim() || defaultPodcastScopeKey;

const isQueryEnabled = (options?: PodcastQueryScopeOptions) =>
  options?.enabled ?? true;

function getPodcastDiscoveryError(error: unknown): {
  message: string;
  code: string | null;
  retryAfter: number | null;
} | null {
  if (!error) return null;
  if (!(error instanceof ApiError)) {
    return {
      message:
        "We couldn't load podcasts. Check your connection and try again.",
      code: null,
      retryAfter: null,
    };
  }
  const details =
    error.details && typeof error.details === "object"
      ? (error.details as Record<string, unknown>)
      : null;
  const code = typeof details?.code === "string" ? details.code : null;
  const message =
    code === "discovery_rate_limited" || error.status === 429
      ? "Podcast discovery is temporarily busy. Try again shortly."
      : error.status === 401 || error.status === 403
        ? "Sign in again to browse podcasts."
        : error.status === 408 || error.status === 502 || error.status === 503
          ? "Podcast discovery is temporarily unavailable. Try again shortly."
          : "We couldn't load podcasts. Check your connection and try again.";
  return {
    message,
    code,
    retryAfter:
      typeof details?.retry_after === "number" ? details.retry_after : null,
  };
}

export const podcastQueryKeys = {
  all: (scopeKey?: string | null) =>
    ["podcast", normalizePodcastScopeKey(scopeKey)] as const,
  search: (
    query: string,
    limit?: number,
    category?: string | null,
    scopeKey?: string | null,
  ) =>
    [
      ...podcastQueryKeys.all(scopeKey),
      "search",
      query,
      limit ?? null,
      category ?? null,
    ] as const,
  trending: (
    limit: number,
    category?: string | null,
    scopeKey?: string | null,
  ) =>
    [
      ...podcastQueryKeys.all(scopeKey),
      "trending",
      limit,
      category ?? null,
    ] as const,
  categories: (scopeKey?: string | null) =>
    [...podcastQueryKeys.all(scopeKey), "categories"] as const,
  subscriptions: (scopeKey?: string | null) =>
    [...podcastQueryKeys.all(scopeKey), "subscriptions"] as const,
  feedBase: (feedId: number, scopeKey?: string | null) =>
    [...podcastQueryKeys.all(scopeKey), "feed", feedId] as const,
  feed: (
    feedId: number,
    query: string,
    limit: number,
    progressFilter: PodcastEpisodeProgressFilter = "all",
    scopeKey?: string | null,
  ) =>
    [
      ...podcastQueryKeys.feedBase(feedId, scopeKey),
      { query, limit, progressFilter },
    ] as const,
  favoriteIds: (scopeKey?: string | null) =>
    [...podcastQueryKeys.all(scopeKey), "favorites", "ids"] as const,
  favoritesBase: (scopeKey?: string | null) =>
    [...podcastQueryKeys.all(scopeKey), "favorites"] as const,
  favorites: (limit: number, offset: number, scopeKey?: string | null) =>
    [...podcastQueryKeys.favoritesBase(scopeKey), limit, offset] as const,
  preview: (rssUrl: string, scopeKey?: string | null) =>
    [...podcastQueryKeys.all(scopeKey), "preview", rssUrl] as const,
};

export function usePodcastSearch(
  query: string,
  options: UsePodcastSearchOptions = {},
) {
  const q = useQuery({
    queryKey: podcastQueryKeys.search(
      query,
      options.limit,
      options.category,
      options.scopeKey,
    ),
    queryFn: () => podcastApi.search(query, options.limit, options.category),
    enabled: !!query && isQueryEnabled(options),
  });
  const error = getPodcastDiscoveryError(q.error);

  return {
    results: q.data || [],
    isLoading: q.isLoading,
    error: error?.message ?? null,
    errorCode: error?.code ?? null,
    retryAfter: error?.retryAfter ?? null,
    failure: q.error ?? null,
    refetch: q.refetch,
  };
}

export function useTrendingPodcasts(
  limit = 10,
  options: UsePodcastSearchOptions = {},
) {
  const q = useQuery({
    queryKey: podcastQueryKeys.trending(
      limit,
      options.category,
      options.scopeKey,
    ),
    queryFn: () => podcastApi.getTrending(limit, options.category),
    enabled: isQueryEnabled(options),
  });
  const error = getPodcastDiscoveryError(q.error);

  return {
    trending: q.data || [],
    isLoading: q.isLoading,
    error: error?.message ?? null,
    errorCode: error?.code ?? null,
    retryAfter: error?.retryAfter ?? null,
    failure: q.error ?? null,
    refetch: q.refetch,
  };
}

export function usePodcastCategories(options: PodcastQueryScopeOptions = {}) {
  const q = useQuery({
    queryKey: podcastQueryKeys.categories(options.scopeKey),
    queryFn: () => podcastApi.getCategories(),
    enabled: isQueryEnabled(options),
    staleTime: 1000 * 60 * 60,
  });

  return {
    categories: q.data || [],
    isLoading: q.isLoading,
    error: q.error ? "Podcast categories are unavailable. Try again." : null,
    failure: q.error ?? null,
  };
}

export function useSubscriptions(options: PodcastQueryScopeOptions = {}) {
  const q = useQuery({
    queryKey: podcastQueryKeys.subscriptions(options.scopeKey),
    queryFn: () => podcastApi.getSubscriptions(),
    enabled: isQueryEnabled(options),
  });

  return {
    feeds: q.data || [],
    isLoading: q.isLoading,
    error: q.error
      ? "We couldn't load your podcast subscriptions. Try again."
      : null,
    failure: q.error ?? null,
    refetch: q.refetch,
  };
}

export function usePodcastFeed(
  feedId: number,
  limit = 20,
  options: PodcastQueryScopeOptions = {},
) {
  const q = useQuery({
    queryKey: podcastQueryKeys.feed(feedId, "", limit, "all", options.scopeKey),
    queryFn: () => podcastApi.getFeed(feedId, limit),
    enabled: !!feedId && isQueryEnabled(options),
  });

  return {
    data: q.data,
    isLoading: q.isLoading,
    isFetching: q.isFetching,
    error: q.error ? "We couldn't load this podcast. Try again." : null,
    failure: q.error ?? null,
    refetch: q.refetch,
  };
}

export function usePodcastFeedDetailQuery(
  feedId: number,
  query: string,
  limit = 20,
  options: PodcastFeedDetailQueryOptions = {},
) {
  const normalizedQuery = query.trim();
  const progressFilter = options.progressFilter ?? "all";
  const q = useInfiniteQuery({
    queryKey: podcastQueryKeys.feed(
      feedId,
      normalizedQuery,
      limit,
      progressFilter,
      options.scopeKey,
    ),
    queryFn: ({ pageParam = 0 }) =>
      podcastApi.getFeed(
        feedId,
        limit,
        pageParam,
        normalizedQuery,
        progressFilter,
      ),
    enabled: !!feedId && isQueryEnabled(options),
    placeholderData: keepPreviousData,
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
    error: q.error ? "We couldn't load this podcast. Try again." : null,
    failure: q.error ?? null,
    refetch: q.refetch,
    fetchNextPage: q.fetchNextPage,
  };
}

export function useFavoriteEpisodeIds(options: PodcastQueryScopeOptions = {}) {
  const q = useQuery({
    queryKey: podcastQueryKeys.favoriteIds(options.scopeKey),
    queryFn: () => podcastApi.getFavoriteEpisodeIds(),
    enabled: isQueryEnabled(options),
  });

  return {
    ids: q.data || [],
    isLoading: q.isLoading,
    error: q.error
      ? "We couldn't load your podcast favorites. Try again."
      : null,
    failure: q.error ?? null,
    refetch: q.refetch,
  };
}

export function usePodcastFavorites(
  limit = 100,
  offset = 0,
  options: PodcastQueryScopeOptions = {},
) {
  const q = useQuery({
    queryKey: podcastQueryKeys.favorites(limit, offset, options.scopeKey),
    queryFn: () => podcastApi.getFavorites(limit, offset),
    enabled: isQueryEnabled(options),
  });

  return {
    items: q.data || [],
    isLoading: q.isLoading,
    error: q.error
      ? "We couldn't load your podcast favorites. Try again."
      : null,
    failure: q.error ?? null,
    refetch: q.refetch,
  };
}

export function usePodcastPreview(
  rssUrl: string,
  options: PodcastQueryScopeOptions = {},
) {
  const q = useQuery({
    queryKey: podcastQueryKeys.preview(rssUrl, options.scopeKey),
    queryFn: () => apiPost("/api/podcast/preview", { rss_url: rssUrl }),
    enabled: !!rssUrl && isQueryEnabled(options),
  });

  return {
    data: q.data,
    isLoading: q.isLoading,
    error: q.error ? "We couldn't open this podcast. Try again." : null,
    failure: q.error ?? null,
    refetch: q.refetch,
  };
}

interface PodcastMutationTarget {
  id: number;
  title?: string;
  feedId?: number;
  feedTitle?: string;
}

export function usePodcastMutations(options: PodcastQueryScopeOptions = {}) {
  const queryClient = useQueryClient();
  const scopeKey = options.scopeKey;
  const subscriptionsQueryKey = podcastQueryKeys.subscriptions(scopeKey);

  const subscribeMutation = useMutation({
    mutationFn: (rssUrl: string) => podcastApi.subscribe(rssUrl),
    onSuccess: (feed) => {
      podcastActivity.feedSubscribed({
        sourceId: "mobile:podcast-subscriptions",
        resource: {
          type: "podcast_feed",
          id: String(feed.id),
          title: feed.title,
        },
      });
      queryClient.setQueryData<PodcastFeed[]>(
        subscriptionsQueryKey,
        (currentFeeds = []) => {
          const existingIndex = currentFeeds.findIndex(
            (currentFeed) =>
              currentFeed.id === feed.id ||
              currentFeed.rss_url === feed.rss_url,
          );
          if (existingIndex < 0) {
            return [...currentFeeds, feed];
          }

          return currentFeeds.map((currentFeed, index) =>
            index === existingIndex ? feed : currentFeed,
          );
        },
      );
      return queryClient.invalidateQueries({
        queryKey: subscriptionsQueryKey,
      });
    },
  });

  const unsubscribeMutation = useMutation({
    mutationFn: (feed: Pick<PodcastFeed, "id" | "title">) =>
      podcastApi.unsubscribe(feed.id),
    onSuccess: (_result, feed) => {
      podcastActivity.feedUnsubscribed({
        sourceId: "mobile:podcast-subscriptions",
        resource: {
          type: "podcast_feed",
          id: String(feed.id),
          title: feed.title,
        },
      });
      queryClient.setQueryData<PodcastFeed[]>(
        subscriptionsQueryKey,
        (currentFeeds = []) =>
          currentFeeds.filter((currentFeed) => currentFeed.id !== feed.id),
      );
      return queryClient.invalidateQueries({
        queryKey: subscriptionsQueryKey,
      });
    },
  });

  const addFavoriteMutation = useMutation({
    mutationFn: (episode: PodcastMutationTarget) =>
      podcastApi.addFavoriteEpisode(episode.id),
    onSuccess: (_result, episode) => {
      podcastActivity.favoriteAdded({
        sourceId: "mobile:podcast-favorites",
        resource: {
          type: "podcast_episode",
          id: String(episode.id),
          title: episode.title,
          sourceId:
            episode.feedId === undefined ? undefined : String(episode.feedId),
          sourceTitle: episode.feedTitle,
        },
      });
      return queryClient.invalidateQueries({
        queryKey: podcastQueryKeys.favoritesBase(scopeKey),
      });
    },
  });

  const removeFavoriteMutation = useMutation({
    mutationFn: (episode: PodcastMutationTarget) =>
      podcastApi.removeFavoriteEpisode(episode.id),
    onSuccess: (_result, episode) => {
      podcastActivity.favoriteRemoved({
        sourceId: "mobile:podcast-favorites",
        resource: {
          type: "podcast_episode",
          id: String(episode.id),
          title: episode.title,
          sourceId:
            episode.feedId === undefined ? undefined : String(episode.feedId),
          sourceTitle: episode.feedTitle,
        },
      });
      return queryClient.invalidateQueries({
        queryKey: podcastQueryKeys.favoritesBase(scopeKey),
      });
    },
  });

  return {
    subscribe: subscribeMutation.mutateAsync,
    unsubscribe: (feedId: number, title?: string) =>
      unsubscribeMutation.mutateAsync({ id: feedId, title: title || "" }),
    addFavorite: (
      episodeId: number,
      target: Omit<PodcastMutationTarget, "id"> = {},
    ) => addFavoriteMutation.mutateAsync({ id: episodeId, ...target }),
    removeFavorite: (
      episodeId: number,
      target: Omit<PodcastMutationTarget, "id"> = {},
    ) => removeFavoriteMutation.mutateAsync({ id: episodeId, ...target }),
    isSubscribing: subscribeMutation.isPending,
    isUnsubscribing: unsubscribeMutation.isPending,
    isAddingFavorite: addFavoriteMutation.isPending,
    isRemovingFavorite: removeFavoriteMutation.isPending,
  };
}
