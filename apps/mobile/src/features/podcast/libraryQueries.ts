import { podcastApi } from "@lumoralingo/api";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  useClientReadQuery,
  podcastQueryKeys,
  type UsePodcastSearchOptions,
  type PodcastQueryScopeOptions,
} from "@lumoralingo/shared";
import {
  podcastTrendingResource,
  podcastCategoriesResource,
  podcastFavoritesResource,
  podcastLibraryEpisodesResource,
  type CacheReadResult,
  type CachedPodcastLibraryEpisode,
} from "@lumoralingo/shared/client-cache";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { loadOnlinePodcastPreview } from "./podcastReadNetwork";

export function useMobileTrendingPodcasts(
  limit = 10,
  options: UsePodcastSearchOptions = {},
) {
  const { locale } = useI18n();
  const query = useClientReadQuery({
    cache: getMobileClientCache(),
    resource: podcastTrendingResource(
      () =>
        loadOnlinePodcastPreview(() =>
          podcastApi.getTrending(limit, options.category),
        ),
      { locale, limit, category: options.category },
    ),
    queryKey: podcastQueryKeys.trending(
      limit,
      options.category,
      options.scopeKey,
    ),
    enabled: options.enabled !== false,
  });
  return {
    trending: query.data ?? [],
    isLoading: query.isLoading,
    isPaused: query.isPaused,
    hasError: query.isError && query.data === undefined,
    errorCode: null,
    failure: query.error,
    refetch: query.refetch,
  };
}

export function useMobilePodcastCategories(
  options: PodcastQueryScopeOptions = {},
) {
  const { locale } = useI18n();
  const query = useClientReadQuery({
    cache: getMobileClientCache(),
    resource: podcastCategoriesResource(
      () => loadOnlinePodcastPreview(() => podcastApi.getCategories()),
      locale,
    ),
    queryKey: podcastQueryKeys.categories(options.scopeKey),
    enabled: options.enabled !== false,
  });
  return {
    categories: query.data ?? [],
    isLoading: query.isLoading,
    failure: query.error,
  };
}

export function useMobilePodcastFavorites(
  limit = 200,
  offset = 0,
  options: PodcastQueryScopeOptions = {},
) {
  const { locale } = useI18n();
  const query = useClientReadQuery({
    cache: getMobileClientCache(),
    resource: podcastFavoritesResource(
      () =>
        loadOnlinePodcastPreview(() => podcastApi.getFavorites(limit, offset)),
      { locale, limit, offset },
    ),
    queryKey: podcastQueryKeys.favorites(limit, offset, options.scopeKey),
    enabled: options.enabled !== false,
  });
  return {
    items: query.data ?? [],
    isLoading: query.isLoading,
    isPaused: query.isPaused,
    hasError: query.isError && query.data === undefined,
    failure: query.error,
    refetch: query.refetch,
  };
}

export function readMobilePodcastLibraryEpisodes(
  episodeIds: number[],
  options: {
    onCached?: (result: CacheReadResult<CachedPodcastLibraryEpisode[]>) => void;
    signal?: AbortSignal;
    force?: boolean;
    cacheOnly?: boolean;
  } = {},
) {
  return getMobileClientCache().read(
    podcastLibraryEpisodesResource(
      () =>
        loadOnlinePodcastPreview(() => podcastApi.getEpisodesBatch(episodeIds)),
      episodeIds,
    ),
    options,
  );
}
