import { useMemo } from "react";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { podcastRecentResource } from "../clientCache";
import { getLocalDataRuntime } from "../localData/runtime";
import {
  libraryDirectoryLocalResource,
  libraryPageLocalResource,
} from "../localData/features/library";
import { podcastSubscriptionsLocalResource } from "../localData/features/podcast";
import { snapshotLocalResource } from "../localData/snapshot";
import { useLocalDataResource } from "./useLocalDataResource";

/** Restore the existing entry queries, not another preview or acquisition owner.
 * Call only after account admission; the caller controls scheduling. Misses stay
 * missing, commits remain observable, and foreground models own validation. */
export function useLibraryEntryWarmup({
  cache,
  request,
  locale,
  sourceId,
  pageSize,
  queryClient,
  podcastEnabled = true,
}: {
  cache: ClientReadCache;
  request: NavigationRequest;
  locale: string;
  sourceId: string;
  pageSize: number;
  queryClient?: QueryClient;
  podcastEnabled?: boolean;
}) {
  const runtime = getLocalDataRuntime(cache);
  if (!runtime) throw new Error("Local data unavailable");
  const resources = useMemo(
    () => ({
      directory: libraryDirectoryLocalResource(request, locale),
      page: libraryPageLocalResource(request, {
        sourceId,
        collectionKey: null,
        locale,
        limit: pageSize,
      }),
      feeds: podcastSubscriptionsLocalResource(request),
      recent: snapshotLocalResource(
        "podcast",
        podcastRecentResource(request, locale),
      ),
    }),
    [request, locale, sourceId, pageSize],
  );
  const options = { runtime, queryClient, synchronize: false };
  useLocalDataResource({ ...options, resource: resources.directory });
  const page = useLocalDataResource({
    ...options,
    resource: resources.page,
    // Query metadata is shared by its observers. Preserve the foreground
    // useSourceLibraryReadModel window identity, including after an idle reread,
    // so growing its local window can retain the already-admitted page.
    continuityKey: JSON.stringify([
      runtime.getAdmission()?.epoch ?? 0,
      sourceId,
      null,
      pageSize,
      locale,
    ]),
  });
  const feeds = useLocalDataResource({
    ...options,
    resource: resources.feeds,
    enabled: podcastEnabled,
  });
  const recent = useLocalDataResource({
    ...options,
    resource: resources.recent,
    enabled: podcastEnabled,
  });
  return {
    books: page.data?.source?.items,
    feeds: feeds.data,
    recentlyPlayed: recent.data,
  };
}
