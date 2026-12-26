import { useCallback, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  clientReadQueryMeta,
  useCacheAdmission,
  useClientReadModel,
  type useNavigationReadModel,
} from "@noquitlingo/shared";
import {
  audiobookLibraryResource,
  CacheReadError,
  navigationSummaryResource,
  type NavigationPreview,
} from "@noquitlingo/shared/client-cache";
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

const previewLimit = 12;

function missingRemoteCover(
  item: NavigationPreview & { audiobook_origin?: string },
) {
  return (
    item.source_type === "audiobook" &&
    item.id === `audiobook:${item.item_id}` &&
    (item.audiobook_origin ?? "remote") === "remote" &&
    !item.thumbnail_url &&
    !item.cover_url
  );
}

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
        previewLimit,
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
  // Home can omit artwork that the admitted audiobook catalog exposes.
  // Read one page, never a detail per tile or a guessed cover URL.
  const needsCovers = !!(
    enabled &&
    !withdrawn &&
    value?.collections.audiobook.previews.some(missingRemoteCover)
  );
  const covers = useQuery(
    {
      queryKey: [
        "desktop-home-audiobook-covers",
        admission.scope,
        admission.epoch,
        locale,
      ],
      meta: clientReadQueryMeta(admission.scope, "navigation"),
      enabled: needsCovers,
      staleTime: 60_000,
      gcTime: 0,
      retry: false,
      queryFn: async ({ signal }) => {
        const page = await audiobookLibraryResource(authFetch, locale, {
          limit: previewLimit,
          offset: 0,
        }).fetch({ signal, validators: {} });
        if (signal.aborted || cache.getAdmission() !== admission)
          throw new CacheReadError("obsolete");
        if (
          page.status !== "modified" ||
          page.data.offset !== 0 ||
          page.data.items.length > previewLimit
        )
          throw new CacheReadError("invalid-response");
        return page.data.items.map(({ id, source_kind, cover_image_url }) => ({
          id,
          url: source_kind === "managed" ? cover_image_url : null,
        }));
      },
    },
    client,
  );
  const enriched = useMemo(() => {
    if (!needsCovers || !value || !covers.isSuccess || !covers.data.length)
      return value;
    const { audiobook } = value.collections;
    const previews = audiobook.previews.map((item) => {
      if (!missingRemoteCover(item)) return item;
      const matches = covers.data.filter((book) => book.id === item.item_id);
      const url = matches.length === 1 ? matches[0].url : null;
      return url ? { ...item, cover_url: url } : item;
    });
    return {
      ...value,
      collections: {
        ...value.collections,
        audiobook: { ...audiobook, previews },
      },
    };
  }, [value, needsCovers, covers.data, covers.isSuccess]);
  const refresh = useCallback(async () => {
    if (!enabled) return;
    await Promise.all([catalog.refetch(), needsCovers && covers.refetch()]);
    if (catalog.data?.items.length) await full.actions.refresh();
  }, [
    enabled,
    catalog.refetch,
    catalog.data,
    full.actions.refresh,
    needsCovers,
    covers.refetch,
  ]);
  return {
    value: enriched,
    refresh,
    deviceCatalogResolved: !enabled || catalog.isSuccess,
  };
}
