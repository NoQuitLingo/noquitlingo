import { useCallback, useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { LocalSourceLibrarySource } from "@lumoralingo/api";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  sourceLibraryDirectoryResource,
  sourceLibraryPageResource,
  sourceLibraryStateResource,
} from "../clientCache/resources/sourceLibrary";
import { useClientReadInfiniteQuery } from "./useClientReadInfiniteQuery";
import { useClientReadQuery } from "./useClientReadQuery";

/** The shelf's directory, selected finite page family, and short-lived user hint
 * have separate lifetimes. Index/AI jobs, opening books and search keep their
 * existing online owners. Both native and non-Query Web hosts use this model. */
export function useSourceLibraryReadModel({
  cache,
  request,
  locale,
  sourceId,
  collectionKey,
  pageSize = 36,
  enabled = true,
  queryClient,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  locale: string;
  sourceId: string | null;
  collectionKey?: string | null;
  pageSize?: number;
  enabled?: boolean;
  queryClient?: QueryClient;
}) {
  const directory = useClientReadQuery({
    cache,
    queryClient,
    enabled,
    resource: sourceLibraryDirectoryResource(request, locale),
    queryKey: ["source-library", "directory"],
  });
  const state = useClientReadQuery({
    cache,
    queryClient,
    enabled,
    resource: sourceLibraryStateResource(request),
    queryKey: ["source-library", "state"],
  });
  // An explicit route already identifies its page. Directory discovery is only
  // needed when the caller has not selected a source; never relabel a fallback.
  const selectedId = sourceId ?? directory.data?.sources[0]?.source_id ?? null;
  const pages = useClientReadInfiniteQuery({
    cache,
    queryClient,
    enabled: enabled && Boolean(selectedId),
    queryKey: ["source-library", "pages", selectedId],
    initialPageParam: 0,
    resource: ({ pageParam, index, revision }) =>
      sourceLibraryPageResource(request, {
        sourceId: selectedId ?? "pending",
        pageSize,
        offset: pageParam,
        index,
        revision,
        locale,
        collectionKey: collectionKey ?? undefined,
      }),
    getNextPageParam: (last) =>
      last.source?.has_more_items && last.source.items.length
        ? last.offset + last.source.items.length
        : undefined,
  });
  const selectedPages = useMemo(() => {
    const current = pages.data?.pages;
    if (!current) return undefined;
    // Query observers and native list updates may briefly overlap page-family
    // transitions. Never relabel a previous source's page as the newly selected
    // source while that source's own head is still loading.
    return current.every(
      (page) => !page.source || page.source.source_id === selectedId,
    )
      ? current
      : undefined;
  }, [pages.data, selectedId]);
  const sources = useMemo<LocalSourceLibrarySource[]>(() => {
    const first = selectedPages?.[0]?.source;
    // A page carries safe source metadata, not collection-directory authority.
    // Once the directory is admitted, its membership wins (including removal).
    const availableSources = directory.data?.sources ?? (first ? [first] : []);
    return availableSources.map((source) => {
      const classification_status =
        state.data?.sources.find((item) => item.source_id === source.source_id)
          ?.classification_status ?? null;
      if (source.source_id !== selectedId)
        return { ...source, classification_status };
      const last = selectedPages?.[selectedPages.length - 1]?.source;
      return {
        ...source,
        ...(first
          ? {
              title: first.title,
              summary: first.summary,
              cover_url: first.cover_url,
            }
          : {}),
        // Concurrent inserts can overlap adjacent offset pages. Preserve one
        // visible row per item; network offsets still use the raw page lengths.
        items: [
          ...new Map(
            selectedPages?.flatMap((page) =>
              (page.source?.items ?? []).map(
                (item) => [item.item_db_id, item] as const,
              ),
            ),
          ).values(),
        ],
        has_more_items: last?.has_more_items ?? source.has_more_items,
        classification_status,
      };
    });
  }, [directory.data, selectedId, selectedPages, state.data]);
  const refresh = useCallback(async () => {
    // A directory refresh must not hide existing eligible pages behind a spinner.
    return Promise.all([
      directory.refetch(),
      state.refetch(),
      ...(selectedId ? [pages.refetch()] : []),
    ]);
  }, [directory.refetch, pages.refetch, selectedId, state.refetch]);
  const refreshShelf = useCallback(
    () => pages.refetch().then(() => undefined),
    [pages.refetch],
  );
  const loadMore = useCallback(() => {
    if (pages.isFetching || !pages.hasNextPage || pages.error)
      return Promise.resolve();
    return pages.fetchNextPage().then(() => undefined);
  }, [pages.error, pages.fetchNextPage, pages.hasNextPage, pages.isFetching]);
  const retryPages = useCallback(() => {
    return (
      pages.isFetchNextPageError ? pages.fetchNextPage() : pages.refetch()
    ).then(() => undefined);
  }, [pages.fetchNextPage, pages.isFetchNextPageError, pages.refetch]);
  const retry = useCallback(async () => {
    await Promise.all([
      ...(directory.error ? [directory.refetch()] : []),
      ...(pages.error ? [retryPages()] : []),
      ...(state.error ? [state.refetch()] : []),
    ]);
  }, [
    directory.error,
    directory.refetch,
    pages.error,
    retryPages,
    state.error,
    state.refetch,
  ]);
  return {
    data: {
      sources,
      sourceId: selectedId,
      hasDirectory: Boolean(directory.data),
      hasPage: Boolean(selectedPages) || !selectedId,
      isLoadMoreError: pages.isFetchNextPageError,
      isLoading:
        !sources.length &&
        !directory.data &&
        (directory.isLoading || pages.isLoading),
      isLoadingMore:
        Boolean(selectedId) &&
        (pages.isLoading ||
          pages.isFetchingNextPage ||
          (!selectedPages && pages.isFetching)),
      isRefreshing:
        directory.isFetching || state.isFetching || pages.isFetching,
      hasNextPage: pages.hasNextPage,
      failure: directory.error ?? pages.error,
      stateFailure: state.error,
    },
    actions: {
      refresh,
      refreshShelf,
      loadMore,
      retry,
      retryPages,
      refreshState: state.refetch,
    },
  };
}
