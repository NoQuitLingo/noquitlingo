import type { LocalSourceLibrarySource, SourceShelfItem } from "@lumoralingo/api";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
  collectionKey: string | null;
  debounceMs?: number;
  pageSize: number;
  query: string;
  search: (request: SourceShelfSearchRequest) => Promise<SourceShelfSearchResponse>;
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
  collectionKey,
  debounceMs = 250,
  pageSize,
  query,
  search,
  sourceId,
}: UseSourceShelfSearchOptions) {
  const normalizedQuery = query.trim();
  const searchKey = useMemo(
    () =>
      sourceId && normalizedQuery
        ? JSON.stringify([sourceId, collectionKey, normalizedQuery])
        : null,
    [collectionKey, normalizedQuery, sourceId],
  );
  const [result, setResult] = useState<SourceShelfSearchResult | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [isInitialLoading, setIsInitialLoading] = useState(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const requestVersionRef = useRef(0);
  const loadMoreInFlightRef = useRef(false);

  useEffect(() => {
    const requestVersion = ++requestVersionRef.current;
    loadMoreInFlightRef.current = false;
    setIsLoadingMore(false);
    setError(null);

    if (!searchKey || !sourceId) {
      setResult(null);
      setIsInitialLoading(false);
      return;
    }

    setIsInitialLoading(true);
    const timer = setTimeout(() => {
      void search({
        collectionKey,
        itemsLimit: pageSize,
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
          setError(
            reason instanceof Error ? reason : new Error("Failed to search shelf."),
          );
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
  }, [collectionKey, debounceMs, normalizedQuery, pageSize, search, searchKey, sourceId]);

  const activeResult = result?.key === searchKey ? result : null;

  const loadMore = useCallback(async () => {
    if (
      !searchKey ||
      !sourceId ||
      !activeResult?.hasMoreItems ||
      loadMoreInFlightRef.current
    ) {
      return;
    }

    const requestVersion = requestVersionRef.current;
    loadMoreInFlightRef.current = true;
    setIsLoadingMore(true);
    setError(null);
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
        setError(
          reason instanceof Error ? reason : new Error("Failed to search shelf."),
        );
      }
    } finally {
      if (requestVersionRef.current === requestVersion) {
        loadMoreInFlightRef.current = false;
        setIsLoadingMore(false);
      }
    }
  }, [activeResult, collectionKey, normalizedQuery, pageSize, search, searchKey, sourceId]);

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
  const actions = useMemo(() => ({ loadMore }), [loadMore]);

  return {
    data,
    actions,
  };
}
