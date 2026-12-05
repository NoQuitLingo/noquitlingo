import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  clientReadQueryMeta,
  useCacheAdmission,
  useClientReadModel,
  type useNavigationReadModel,
} from "@lumoralingo/shared";
import {
  CacheReadError,
  navigationSummaryResource,
} from "@lumoralingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import {
  emptySourceSummary,
  loadDesktopNavigationCatalog,
  mergeDesktopAudiobooksIntoSourceSummary,
} from "../../api/navDashboard";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { isDesktopRuntime } from "../../utils/desktopBridge";

type SummarySection = ReturnType<
  typeof useNavigationReadModel
>["data"]["summary"];

/** Device-only enrichment is never persisted into a backend entity. It cannot
 * delay backend metadata or survive the admission epoch that requested it. */
export function useDesktopNavigationSummary(
  remote: SummarySection,
  locale: string,
) {
  const cache = getWebClientCache();
  const client = getWebClientReadQueryClient();
  const admission = useCacheAdmission(cache);
  const enabled = isDesktopRuntime() && Boolean(admission.scope);
  const withdrawn =
    remote.availability === "restricted" ||
    (remote.error instanceof CacheReadError &&
      ["unauthorized", "forbidden", "not-found", "revision-changed"].includes(
        remote.error.code,
      ));
  const catalog = useQuery(
    {
      queryKey: ["desktop-home-audiobooks", admission.scope, admission.epoch],
      meta: clientReadQueryMeta(admission.scope, "navigation"),
      enabled:
        enabled &&
        !withdrawn &&
        Boolean(remote.value || (remote.error && !remote.isLoading)),
      staleTime: 60_000,
      retry: false,
      queryFn: ({ signal }) =>
        loadDesktopNavigationCatalog(
          () => !signal.aborted && cache.getAdmission() === admission,
        ),
    },
    client,
  );
  const full = useClientReadModel(
    cache,
    navigationSummaryResource(authFetch, {
      collection: "audiobook",
      previewLimit: 5000,
      locale,
    }),
    enabled && !withdrawn && Boolean(catalog.data?.items.length),
    client,
  );
  const value = useMemo(() => {
    if (!enabled || withdrawn || !catalog.data?.items.length)
      return remote.value;
    // Unknown/loading is not a known empty backend. Local-only fallback is
    // allowed on a transient remote failure, never a terminal withdrawal.
    if (!remote.value && (!remote.error || remote.isLoading)) return undefined;
    const summary = remote.value ?? emptySourceSummary();
    return mergeDesktopAudiobooksIntoSourceSummary(
      full.data.value
        ? {
            ...summary,
            collections: {
              ...summary.collections,
              audiobook: full.data.value.collections.audiobook,
            },
          }
        : summary,
      catalog.data.items,
      {
        previewLimit: 12,
        sharesActiveBackend: catalog.data.sharesActiveBackend,
      },
    );
  }, [
    enabled,
    withdrawn,
    catalog.data,
    remote.value,
    remote.error,
    remote.isLoading,
    full.data.value,
  ]);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    await catalog.refetch();
    if (catalog.data?.items.length) await full.actions.refresh();
  }, [enabled, catalog.refetch, catalog.data, full.actions.refresh]);
  return {
    value,
    refresh,
    deviceCatalogResolved: !enabled || catalog.isSuccess,
  };
}
