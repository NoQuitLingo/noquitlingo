import { podcastApi } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  useClientReadQuery,
  usePodcastFavoritesReadModel,
  podcastQueryKeys,
  type UsePodcastSearchOptions,
  type PodcastQueryScopeOptions,
} from "@noquitlingo/shared";
import {
  podcastTrendingResource,
  podcastCategoriesResource,
} from "@noquitlingo/shared/client-cache";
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
    // An inactive neighbor can have no usable snapshot without fetching yet.
    // Only an admitted result (including []) establishes an empty chart.
    isLoading: query.data === undefined && !query.isError && !query.isPaused,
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
    refetch: query.refetch,
  };
}

export function useMobilePodcastFavorites(
  limit = 200,
  offset = 0,
  options: PodcastQueryScopeOptions & { synchronize?: boolean } = {},
) {
  const query = usePodcastFavoritesReadModel(
    limit,
    offset,
    options.enabled !== false,
    options.synchronize !== false,
  );
  // A passive local miss is unknown, not empty or a failed acquisition. Keep
  // the neighboring pane pending until selection/preparation can supply it;
  // actual storage failures and admission restrictions still surface normally.
  const awaitingPreparation =
    options.synchronize === false &&
    query.availability === "missing" &&
    query.persistence !== "failed";
  const failure = awaitingPreparation ? null : query.failure;
  return {
    items: query.data ?? [],
    isLoading: query.isLoading || awaitingPreparation,
    isPaused: false,
    hasError: Boolean(failure) && query.data === undefined,
    failure,
    refetch: query.refresh,
  };
}

export { readPodcastLibraryEpisodes as readMobilePodcastLibraryEpisodes } from "@noquitlingo/shared/local-data";
