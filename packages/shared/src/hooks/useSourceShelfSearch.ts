import type {
  LocalSourceLibrarySource,
  SourceShelfItem,
} from "@lumoralingo/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useCacheAdmission } from "./useCacheAdmission";
import type { ClientReadCache } from "../clientCache/clientReadCache";

export type SourceShelfSearchRequest = {
  sourceId: string;
  collectionKey: string | null;
  searchQuery: string;
  itemsLimit: number;
  itemsOffset: number;
};

type SourceShelfSearchResponse = {
  sources: LocalSourceLibrarySource[];
};

type SourceShelfSearchResult = {
  hasMoreItems: boolean;
  itemCount: number;
  items: SourceShelfItem[];
  key: string;
};

type UseSourceShelfSearchOptions = {
  cache: ClientReadCache;
  collectionKey: string | null;
  debounceMs?: number;
  pageSize: number;
  query: string;
  /** Committed shelf snapshot; refresh the loaded window when it changes. */
  revision?: unknown;
  search: (
    request: SourceShelfSearchRequest,
  ) => Promise<SourceShelfSearchResponse>;
  sourceId: string | null;
};

const mergeSearchItems = (
  current: SourceShelfItem[],
  incoming: SourceShelfItem[],
) => {
  const byId = new Map(current.map((item) => [item.item_db_id, item]));
  for (const item of incoming) byId.set(item.item_db_id, item);
  return Array.from(byId.values());
};

export function useSourceShelfSearch({
  cache,
  collectionKey,
  debounceMs = 250,
  pageSize,
  query,
  revision,
  search,
  sourceId,
}: UseSourceShelfSearchOptions) {
  const { scope, epoch } = useCacheAdmission(cache);
  const normalizedQuery = query.trim();
  const searchKey = useMemo(
    () =>
      scope && sourceId && normalizedQuery
        ? JSON.stringify([
            scope,
            epoch,
            sourceId,
            collectionKey,
            normalizedQuery,
          ])
        : null,
    [scope, epoch, collectionKey, normalizedQuery, sourceId],
  );
  const [result, setResult] = useState<SourceShelfSearchResult | null>(null);
  const [failure, setFailure] = useState<{ key: string; error: Error } | null>(
    null,
  );
  const error = failure?.key === searchKey ? failure.error : null;
  const [isInitialLoading, setIsInitialLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [retryVersion, setRetryVersion] = useState(0);
  const requestVersionRef = useRef(0);
  const loadMoreInFlightRef = useRef(false);
  const windowRef = useRef({ key: searchKey, limit: pageSize });

  useEffect(() => {
    const requestVersion = ++requestVersionRef.current;
    loadMoreInFlightRef.current = false;
    setIsLoadingMore(false);
    setFailure(null);

    if (!searchKey || !sourceId) {
      setResult(null);
      setIsInitialLoading(false);
      return;
    }

    if (windowRef.current.key !== searchKey) {
      windowRef.current = { key: searchKey, limit: pageSize };
    }
    setIsInitialLoading(true);
    const timer = setTimeout(() => {
      void search({
        collectionKey,
        itemsLimit: Math.max(pageSize, windowRef.current.limit),
        itemsOffset: 0,
        searchQuery: normalizedQuery,
        sourceId,
      })
        .then((response) => {
          if (requestVersionRef.current !== requestVersion) return;
          const source = response.sources.find(
            (candidate) => candidate.source_id === sourceId,
          );
          const items = source?.items ?? [];
          setResult({
            hasMoreItems: Boolean(source?.has_more_items),
            itemCount: source?.item_count ?? items.length,
            items,
            key: searchKey,
          });
        })
        .catch((reason: unknown) => {
          if (requestVersionRef.current !== requestVersion) return;
          setFailure({
            key: searchKey,
            error:
              reason instanceof Error
                ? reason
                : new Error("Failed to search shelf."),
          });
          setResult({
            hasMoreItems: false,
            itemCount: 0,
            items: [],
            key: searchKey,
          });
        })
        .finally(() => {
          if (requestVersionRef.current === requestVersion) {
            setIsInitialLoading(false);
          }
        });
    }, debounceMs);

    return () => {
      clearTimeout(timer);
      if (requestVersionRef.current === requestVersion) {
        requestVersionRef.current += 1;
      }
    };
  }, [
    collectionKey,
    debounceMs,
    normalizedQuery,
    pageSize,
    retryVersion,
    revision,
    search,
    searchKey,
    sourceId,
  ]);

  const activeResult = result?.key === searchKey ? result : null;

  const loadMore = useCallback(
    async (force = false) => {
      if (
        !searchKey ||
        !sourceId ||
        !activeResult?.hasMoreItems ||
        loadMoreInFlightRef.current ||
        (error && !force)
      ) {
        return;
      }

      const requestVersion = requestVersionRef.current;
      loadMoreInFlightRef.current = true;
      windowRef.current = {
        key: searchKey,
        limit: activeResult.items.length + pageSize,
      };
      setIsLoadingMore(true);
      setFailure(null);
      try {
        const response = await search({
          collectionKey,
          itemsLimit: pageSize,
          itemsOffset: activeResult.items.length,
          searchQuery: normalizedQuery,
          sourceId,
        });
        if (requestVersionRef.current !== requestVersion) return;
        const source = response.sources.find(
          (candidate) => candidate.source_id === sourceId,
        );
        const incomingItems = source?.items ?? [];
        setResult((current) => {
          if (current?.key !== searchKey) return current;
          const items = mergeSearchItems(current.items, incomingItems);
          return {
            hasMoreItems: Boolean(source?.has_more_items),
            itemCount: source?.item_count ?? items.length,
            items,
            key: searchKey,
          };
        });
      } catch (reason) {
        if (requestVersionRef.current === requestVersion) {
          setFailure({
            key: searchKey,
            error:
              reason instanceof Error
                ? reason
                : new Error("Failed to search shelf."),
          });
        }
      } finally {
        if (requestVersionRef.current === requestVersion) {
          loadMoreInFlightRef.current = false;
          setIsLoadingMore(false);
        }
      }
    },
    [
      activeResult,
      collectionKey,
      error,
      normalizedQuery,
      pageSize,
      search,
      searchKey,
      sourceId,
    ],
  );

  const isActive = searchKey !== null;
  const data = useMemo(
    () => ({
      error,
      hasMoreItems: activeResult?.hasMoreItems ?? false,
      isActive,
      isInitialLoading: isActive && (isInitialLoading || activeResult === null),
      isLoadingMore,
      itemCount: activeResult?.itemCount ?? 0,
      items: activeResult?.items ?? [],
    }),
    [activeResult, error, isActive, isInitialLoading, isLoadingMore],
  );
  const retry = useCallback(() => {
    if (activeResult?.hasMoreItems) return loadMore(true);
    setRetryVersion((value) => value + 1);
    return Promise.resolve();
  }, [activeResult?.hasMoreItems, loadMore]);
  const actions = useMemo(() => ({ loadMore, retry }), [loadMore, retry]);

  return {
    data,
    actions,
  };
}
