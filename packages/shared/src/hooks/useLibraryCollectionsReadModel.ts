import { useCallback, useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { sourceLibraryStateResource } from "../clientCache/resources/sourceLibrary";
import { useClientReadQuery } from "./useClientReadQuery";
import { getLocalDataRuntime } from "../localData/runtime";
import { libraryDirectoryLocalResource } from "../localData/features/library";
import { useLocalDataResource } from "./useLocalDataResource";

/** Collection metadata is projected separately from domain-owned catalogs.
 * Audiobook and Comic hubs keep their authoritative catalog/read models while
 * reusing the account-scoped collection scheme for their built-in source. */
export function useLibraryCollectionsReadModel({
  cache,
  request,
  locale,
  sourceId,
  enabled = true,
  queryClient,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  locale: string;
  sourceId: string;
  enabled?: boolean;
  queryClient?: QueryClient;
}) {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new Error("Local data unavailable");
  const resource = useMemo(
    () => libraryDirectoryLocalResource(request, locale),
    [request, locale],
  );
  const directory = useLocalDataResource({
    runtime,
    resource,
    enabled,
    queryClient,
  });
  const state = useClientReadQuery({
    cache,
    queryClient,
    enabled,
    resource: sourceLibraryStateResource(request),
    queryKey: ["source-library", "state"],
  });
  const source = useMemo(() => {
    const selected = directory.data?.sources.find(
      (candidate) => candidate.source_id === sourceId,
    );
    if (!selected) return null;
    const classificationStatus =
      state.data?.sources.find((candidate) => candidate.source_id === sourceId)
        ?.classification_status ?? null;
    return { ...selected, classification_status: classificationStatus };
  }, [directory.data, sourceId, state.data]);
  const refresh = useCallback(
    () => Promise.all([directory.refresh(), state.refetch()]),
    [directory.refresh, state.refetch],
  );

  return {
    data: {
      source,
      hasDirectory: Boolean(directory.data),
      isLoading: directory.isLoading && !directory.data,
      isRefreshing: directory.refreshStatus === "running" || state.isFetching,
      failure: directory.failure ?? state.error,
    },
    actions: { refresh },
  };
}
