import { useCallback, useEffect, useMemo } from "react";
import {
  authService,
  subscribeContentUploadBatchCompletions,
  type ContentUploadKind,
} from "@noquitlingo/api";
import type { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import {
  audiobookShelfLocalResource,
  comicShelfLocalResource,
  comicDisplayStateLocalResource,
} from "../localData/features/libraryCatalog";
import { useLocalResourceModel } from "./useLocalSnapshotModel";
import { useCacheAdmission } from "./useCacheAdmission";

/** Upload queues suppress per-file invalidations. Refresh only this mounted
 * shelf's authoritative core after its own account's batch actually settles. */
export function useContentUploadShelfRefresh(
  cache: ClientReadCache,
  refresh: () => Promise<unknown>,
  kind?: ContentUploadKind,
) {
  const admission = useCacheAdmission(cache);
  useEffect(() => {
    const ownerScope = authService.getSessionScope();
    const isCurrent = authService.captureRuntimeGuard();
    return subscribeContentUploadBatchCompletions((event) => {
      if (
        !ownerScope ||
        event.scope !== ownerScope ||
        (kind && event.readyKinds && !event.readyKinds.includes(kind)) ||
        !isCurrent() ||
        cache.getAdmission() !== admission
      )
        return;
      // A refresh failure cannot turn a successful upload into a failed upload.
      void refresh().catch(() => undefined);
    });
  }, [admission, cache, kind, refresh]);
}

interface Options {
  cache: ClientReadCache;
  request: NavigationRequest;
  locale: string;
  queryClient?: QueryClient;
}
export function useAudiobookLibraryReadModel(options: Options) {
  const resource = useMemo(
    () => audiobookShelfLocalResource(options.request),
    [options.request],
  );
  const core = useLocalResourceModel(
    options.cache,
    resource,
    true,
    options.queryClient,
  );
  useContentUploadShelfRefresh(
    options.cache,
    core.actions.refresh,
    "audiobook",
  );
  return {
    data: {
      books: core.data.value?.items ?? [],
      hasContent: Boolean(core.data.value),
      isLoading: core.data.isLoading,
      isRefreshing: core.data.isRefreshing,
      failure: core.data.error,
      coverage: core.data.coverage,
    },
    actions: core.actions,
  };
}

export function useComicLibraryReadModel(options: Options) {
  const coreResource = useMemo(
    () => comicShelfLocalResource(options.request),
    [options.request],
  );
  const stateResource = useMemo(
    () => comicDisplayStateLocalResource(options.request),
    [options.request],
  );
  const core = useLocalResourceModel(
    options.cache,
    coreResource,
    true,
    options.queryClient,
  );
  const state = useLocalResourceModel(
    options.cache,
    stateResource,
    true,
    options.queryClient,
  );
  const items = useMemo(() => {
    const states = new Map(
      state.data.value?.items.map((row) => [row.source_id, row]),
    );
    return (core.data.value?.items ?? []).map((item) => ({
      ...item,
      progress: states.get(item.source_id)?.progress ?? null,
      // Unknown preview must not be advertised as "new" or "start". Opening
      // remains safe: the reader independently resolves current revision/resume.
      progressKnown: states.has(item.source_id),
    }));
  }, [core.data.value, state.data.value]);
  const refresh = useCallback(
    () => Promise.all([core.actions.refresh(), state.actions.refresh()]),
    [core.actions.refresh, state.actions.refresh],
  );
  useContentUploadShelfRefresh(options.cache, refresh, "comic");
  return {
    data: {
      items,
      hasContent: Boolean(core.data.value),
      isLoading: core.data.isLoading,
      isRefreshing: core.data.isRefreshing || state.data.isRefreshing,
      failure: core.data.error ?? state.data.error,
      hasState: Boolean(state.data.value),
      coverage: core.data.coverage,
    },
    actions: { refresh },
  };
}
