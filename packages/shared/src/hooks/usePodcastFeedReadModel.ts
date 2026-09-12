import { useCallback, useEffect, useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { PodcastEpisodeProgressFilter } from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  podcastFeedPageResource,
  podcastFeedStatePageResource,
  type CachedPodcastFeedPage,
  type CachedPodcastFeedStatePage,
} from "../clientCache/resources/podcastFeed";
import { useClientReadInfiniteQuery } from "./useClientReadInfiniteQuery";
import { podcastQueryKeys } from "./usePodcast";

/** Feed metadata may outlive progress. An absent preview/subscription is unknown,
 * not "unplayed" or "unsubscribed". Playing, downloads and provider jobs keep
 * their authoritative domain owners; this model never queues those actions. */
export function usePodcastFeedReadModel({
  cache,
  request,
  feedId,
  locale,
  query = "",
  progressFilter = "all",
  pageSize = 50,
  enabled = true,
  scopeKey,
  queryClient,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  feedId: number;
  locale: string;
  query?: string;
  progressFilter?: PodcastEpisodeProgressFilter;
  pageSize?: number;
  enabled?: boolean;
  scopeKey?: string | null;
  queryClient?: QueryClient;
}) {
  const valid = Number.isSafeInteger(feedId) && feedId > 0;
  const options = {
    feedId: valid ? feedId : 1,
    locale,
    query: query.trim(),
    progressFilter,
    pageSize,
  };
  const prefix = podcastQueryKeys.feed(
    feedId,
    options.query,
    pageSize,
    progressFilter,
    scopeKey,
  );
  const core = useClientReadInfiniteQuery<CachedPodcastFeedPage, number>({
    cache,
    queryClient,
    enabled: enabled && valid,
    queryKey: [...prefix, "core"],
    initialPageParam: 0,
    getPageIdentity: (page) => [
      page.offset,
      page.total_episodes,
      page.episodes.map((episode) => episode.id),
    ],
    resource: ({ pageParam, index, revision }) =>
      podcastFeedPageResource(request, {
        ...options,
        offset: pageParam,
        index,
        revision,
      }),
    getNextPageParam: (last) =>
      last.episodes.length &&
      last.offset + last.episodes.length < last.total_episodes
        ? last.offset + last.episodes.length
        : undefined,
  });
  const state = useClientReadInfiniteQuery<CachedPodcastFeedStatePage, number>({
    cache,
    queryClient,
    enabled: enabled && valid,
    queryKey: [...prefix, "state"],
    initialPageParam: 0,
    getPageIdentity: (page) => [
      page.offset,
      page.total_episodes,
      page.episodes.map((episode) => episode.id),
    ],
    resource: ({ pageParam, index, revision }) =>
      podcastFeedStatePageResource(request, {
        ...options,
        offset: pageParam,
        index,
        revision,
      }),
    getNextPageParam: (last) =>
      last.episodes.length &&
      last.offset + last.episodes.length < last.total_episodes
        ? last.offset + last.episodes.length
        : undefined,
  });
  const coreDepth = core.data?.pages.length ?? 0;
  const stateDepth = state.data?.pages.length ?? 0;
  const fetchStatePage = state.fetchNextPage;
  useEffect(() => {
    // Metadata may advance while progress is refreshing. Catch its preview up
    // even if the core list has already reached the end and cannot load more.
    if (
      enabled &&
      valid &&
      stateDepth > 0 &&
      stateDepth < coreDepth &&
      !state.isFetching &&
      !state.error &&
      state.hasNextPage
    )
      void fetchStatePage();
  }, [
    enabled,
    valid,
    coreDepth,
    stateDepth,
    state.isFetching,
    state.error,
    state.hasNextPage,
    fetchStatePage,
  ]);
  const feed = core.data?.pages[0]?.feed;
  const episodes = useMemo(() => {
    const states = new Map(
      state.data?.pages.flatMap((page) =>
        page.episodes.map((episode) => [episode.id, episode] as const),
      ),
    );
    // Offset pagination can overlap across concurrent insertions. Keep one
    // visible row per stable ID, while page offsets still follow raw page size.
    const rows = new Map(
      core.data?.pages.flatMap((page) =>
        page.episodes.map((episode) => [episode.id, episode] as const),
      ),
    );
    return [...rows.values()].map((episode) => ({
      ...episode,
      preview: states.get(episode.id),
    }));
  }, [core.data, state.data]);
  const refresh = useCallback(async () => {
    return Promise.all([core.refetch(), state.refetch()]);
  }, [core.refetch, state.refetch]);
  const loadMore = useCallback(async () => {
    if (core.isFetching || !core.hasNextPage || core.error) return;
    await Promise.all([
      core.fetchNextPage(),
      ...(state.hasNextPage && !state.isFetching && !state.error
        ? [state.fetchNextPage()]
        : []),
    ]);
  }, [
    core.error,
    core.fetchNextPage,
    core.hasNextPage,
    core.isFetching,
    state.error,
    state.fetchNextPage,
    state.hasNextPage,
    state.isFetching,
  ]);
  const retry = useCallback(async () => {
    await Promise.all([
      ...(core.error
        ? [core.isFetchNextPageError ? core.fetchNextPage() : core.refetch()]
        : []),
      ...(state.error
        ? [state.isFetchNextPageError ? state.fetchNextPage() : state.refetch()]
        : []),
    ]);
  }, [
    core.error,
    core.fetchNextPage,
    core.isFetchNextPageError,
    core.refetch,
    state.error,
    state.fetchNextPage,
    state.isFetchNextPageError,
    state.refetch,
  ]);
  return {
    data: {
      feed: enabled && valid ? feed : undefined,
      episodes: enabled && valid ? episodes : [],
      isSubscribed:
        enabled && valid && feed
          ? state.data?.pages[0]?.is_subscribed
          : undefined,
      totalEpisodes:
        enabled && valid && feed
          ? (core.data?.pages.at(-1)?.total_episodes ?? 0)
          : 0,
      isLoading: valid && core.isLoading,
      isLoadingMore: core.isFetchingNextPage,
      isLoadMoreError: core.isFetchNextPageError,
      isRefreshing: core.isFetching || state.isFetching,
      hasNextPage: enabled && valid && core.hasNextPage,
      failure: core.error,
      stateFailure: state.error,
    },
    actions: { refresh, loadMore, retry },
  };
}
