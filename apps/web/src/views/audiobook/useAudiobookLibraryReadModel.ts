import { useCallback, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  clientReadQueryMeta,
  useClientReadQuery,
  useContentUploadShelfRefresh,
} from "@lumoralingo/shared";
import { CacheReadError } from "@lumoralingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import { authService } from "@lumoralingo/api";
import {
  listDesktopLocalAudiobooks,
  mergeAudiobookCatalogs,
  normalizeSharedActiveBackendCatalog,
  type AudiobookLibraryItem,
} from "../../api/audiobook";
import { desktopLocalAudiobookSharesActiveBackend } from "../../api/audiobookLocalContent";
import { getDesktopLocalAuthRuntime } from "../../utils/desktopLocalAuthRuntime";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { webAudiobookLibraryResource } from "./audiobookLibraryResource";
import {
  listAudiobookDownloads,
  subscribeAudiobookDownloads,
} from "../../utils/audiobookDownloads";

export function useAudiobookLibraryReadModel() {
  const { locale } = useI18n();
  const cache = getWebClientCache();
  const client = getWebClientReadQueryClient();
  const core = useClientReadQuery({
    cache,
    queryClient: client,
    queryKey: ["web-audiobook-library", "backend"],
    resource: webAudiobookLibraryResource(authFetch, locale),
  });
  useContentUploadShelfRefresh(cache, core.refetch);
  const scope = cache.getScope();
  const downloadScope = authService.getSessionScope();
  const downloadsEnabled = Boolean(downloadScope);
  const downloads = useQuery(
    {
      queryKey: ["web-audiobook-library", "downloads", downloadScope],
      enabled: downloadsEnabled,
      gcTime: 0,
      staleTime: 0,
      retry: false,
      networkMode: "always",
      queryFn: () => listAudiobookDownloads(downloadScope),
    },
    client,
  );
  const {
    data: downloadRecords,
    isPending: downloadsPending,
    refetch: refetchDownloads,
  } = downloads;
  useEffect(
    () =>
      subscribeAudiobookDownloads(() => {
        void refetchDownloads();
      }),
    [refetchDownloads],
  );
  const local = useQuery(
    {
      queryKey: ["web-audiobook-library", "device", scope],
      meta: clientReadQueryMeta(scope, "navigation"),
      enabled: Boolean(scope),
      gcTime: 0,
      staleTime: 0,
      retry: false,
      // This is loopback discovery, not public Internet access. No durable Query
      // persistence is installed; every mounted library checks the live plane.
      networkMode: "always",
      refetchOnWindowFocus: false,
      queryFn: async ({ signal }) => {
        const isCurrent = authService.captureRuntimeGuard();
        const sharesActiveBackend =
          await desktopLocalAudiobookSharesActiveBackend();
        if (signal.aborted || !isCurrent() || cache.getScope() !== scope)
          throw new CacheReadError("obsolete");
        const catalog = await listDesktopLocalAudiobooks({ signal });
        if (signal.aborted || !isCurrent() || cache.getScope() !== scope)
          throw new CacheReadError("obsolete");
        return { catalog, sharesActiveBackend, isCurrent };
      },
    },
    client,
  );
  const localData = local.data?.isCurrent() ? local.data : undefined;
  const sharesBackend =
    Boolean(getDesktopLocalAuthRuntime()) ||
    localData?.sharesActiveBackend ||
    localData?.catalog?.sharesActiveBackend;
  const denied =
    core.error instanceof CacheReadError &&
    ["unauthorized", "forbidden", "not-found"].includes(core.error.code);
  const books = useMemo(() => {
    if (sharesBackend) {
      if (denied) return [];
      // The loopback operator catalog omits private uploads and RSS feeds.
      // Once admitted, the composed authenticated library owns membership,
      // including an authoritative empty library after removal.
      return normalizeSharedActiveBackendCatalog(
        core.data ?? localData?.catalog?.items,
      );
    }
    return mergeAudiobookCatalogs(localData?.catalog?.items, core.data);
  }, [core.data, denied, localData, sharesBackend]);
  const mergedBooks = useMemo(() => {
    const byCatalogKey = new Map(
      books.map((book) => [book.catalog_key, book] as const),
    );
    const grouped = new Map<string, NonNullable<typeof downloadRecords>>();
    for (const record of downloadRecords ?? []) {
      const records = grouped.get(record.parentId) ?? [];
      records.push(record);
      grouped.set(record.parentId, records);
    }
    for (const [bookId, records] of grouped) {
      const current = books.find(
        (book) => book.id === bookId && book.origin !== "local",
      );
      if (current) {
        byCatalogKey.set(current.catalog_key, {
          ...current,
          downloaded_track_count: records.length,
          retained_download: current.subscribed === false,
          cover_image_url:
            current.cover_image_url ??
            records.find((record) => record.artworkStorageRef)
              ?.artworkStorageRef ??
            null,
        });
        continue;
      }
      const first = records[0];
      const retained: AudiobookLibraryItem = {
        id: bookId,
        title: first.parentTitle,
        author: first.creator ?? undefined,
        cover_image_url:
          records.find((record) => record.artworkStorageRef)
            ?.artworkStorageRef ?? null,
        track_count: first.chapterCount ?? records.length,
        transcript_status: records.every((record) => record.transcript)
          ? "completed"
          : "none",
        subscribed: false,
        source_kind: "rss",
        provenance_label: "RSS",
        catalog_key: `remote:${encodeURIComponent(bookId)}`,
        availability: ["remote"],
        origin: "remote",
        downloaded_track_count: records.length,
        retained_download: true,
      };
      byCatalogKey.set(retained.catalog_key, retained);
    }
    return [...byCatalogKey.values()];
  }, [books, downloadRecords]);
  // Presentation eligibility comes from the admitted backend membership, never
  // a device catalog or retained download. Keep the backend's exact item ID even
  // when the existing catalog adapter normalizes a display identity.
  const removableLibraryEntryIds = useMemo<ReadonlyMap<string, string>>(() => {
    const result = new Map<string, string>();
    if (denied) return result;
    const memberships = new Map(
      (core.data ?? [])
        .filter(
          (entry) =>
            entry.source_kind === "operator" || entry.source_kind === "managed",
        )
        .map((entry) => [entry.id.trim(), entry.id] as const),
    );
    for (const book of mergedBooks) {
      const itemId = memberships.get(book.id);
      if (itemId && (sharesBackend || book.availability.includes("remote")))
        result.set(book.catalog_key, itemId);
    }
    return result;
  }, [core.data, denied, mergedBooks, sharesBackend]);
  const { refetch: refetchCore } = core;
  const { refetch: refetchLocal } = local;
  const refresh = useCallback(
    () => Promise.all([refetchCore(), refetchLocal(), refetchDownloads()]),
    [refetchCore, refetchDownloads, refetchLocal],
  );
  const hasContent = Boolean(
    mergedBooks.length > 0 ||
    core.data ||
    (localData?.catalog && !sharesBackend),
  );
  return {
    data: {
      books: mergedBooks,
      removableLibraryEntryIds,
      hasContent,
      isLoading:
        !denied &&
        !hasContent &&
        (core.isLoading ||
          local.isPending ||
          (downloadsEnabled && downloadsPending)),
      failure: core.error ?? local.error,
      scope,
    },
    actions: { refresh },
  };
}
