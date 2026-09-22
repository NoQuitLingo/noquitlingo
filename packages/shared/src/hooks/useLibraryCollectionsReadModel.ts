import { useCallback, useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  sourceLibraryDirectoryResource,
  sourceLibraryStateResource,
} from "../clientCache/resources/sourceLibrary";
import { useClientReadQuery } from "./useClientReadQuery";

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
    () => Promise.all([directory.refetch(), state.refetch()]),
    [directory.refetch, state.refetch],
  );

  return {
    data: {
      source,
      hasDirectory: Boolean(directory.data),
      isLoading: directory.isLoading && !directory.data,
      isRefreshing: directory.isFetching || state.isFetching,
      failure: directory.error ?? state.error,
    },
    actions: { refresh },
  };
}
