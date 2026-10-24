import { useCallback, useEffect, useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  clientReadQueryMeta,
  useAudiobookLibraryReadModel as useBackendAudiobookLibrary,
  useCacheAdmission,
} from "@lumoralingo/shared";
import { CacheReadError } from "@lumoralingo/shared/client-cache";
import { LocalDataError } from "@lumoralingo/shared/local-data";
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
import {
  listAudiobookDownloads,
  subscribeAudiobookDownloads,
} from "../../utils/audiobookDownloads";

export function useAudiobookLibraryReadModel() {
  const { locale } = useI18n();
  const cache = getWebClientCache();
  const client = getWebClientReadQueryClient();
  const core = useBackendAudiobookLibrary({
    cache,
    queryClient: client,
    request: authFetch,
    locale,
  });
  const admission = useCacheAdmission(cache);
  const scope = admission?.scope ?? null;
  const backendBooks = core.data.books;
  const downloadScope = authService.getSessionScope();
  const downloadsEnabled = Boolean(downloadScope);
  const downloads = useQuery(
    {
      queryKey: [
        "web-audiobook-library",
        "downloads",
        downloadScope,
        admission?.epoch,
      ],
      enabled: downloadsEnabled,
      gcTime: 0,
      staleTime: 0,
      retry: false,
      networkMode: "always",
      queryFn: async ({ signal }) => {
        const isCurrent = authService.captureRuntimeGuard();
        const records = await listAudiobookDownloads(downloadScope);
        if (
          signal.aborted ||
          !isCurrent() ||
          cache.getAdmission() !== admission
        )
          throw new CacheReadError("obsolete");
        return records;
      },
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
      queryKey: ["web-audiobook-library", "device", scope, admission?.epoch],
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
        if (
          signal.aborted ||
          !isCurrent() ||
          cache.getAdmission() !== admission
        )
          throw new CacheReadError("obsolete");
        const catalog = await listDesktopLocalAudiobooks({ signal });
        if (
          signal.aborted ||
          !isCurrent() ||
          cache.getAdmission() !== admission
        )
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
    (core.data.failure instanceof LocalDataError &&
      core.data.failure.code === "restricted") ||
    (core.data.failure instanceof CacheReadError &&
      ["unauthorized", "forbidden", "not-found"].includes(
        core.data.failure.code,
      ));
  const books = useMemo(() => {
    if (sharesBackend) {
      // Loopback discovery is not membership authority. In particular, neither
      // pending SQL admission nor a persisted denial can fall back to it.
      if (denied || !core.data.hasContent) return [];
      return normalizeSharedActiveBackendCatalog(backendBooks);
    }
    return mergeAudiobookCatalogs(localData?.catalog?.items, backendBooks);
  }, [backendBooks, core.data.hasContent, denied, localData, sharesBackend]);
  const mergedBooks = useMemo(() => {
    // Keep download ownership intact, but never use its presentation metadata
    // to resurrect backend-denied cards before/after a cold SQL restoration.
    if (denied || (!core.data.hasContent && core.data.isLoading)) return books;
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
  }, [
    books,
    core.data.hasContent,
    core.data.isLoading,
    denied,
    downloadRecords,
  ]);
  // Presentation eligibility comes from the admitted backend membership, never
  // a device catalog or retained download. Keep the backend's exact item ID even
  // when the existing catalog adapter normalizes a display identity.
  const removableLibraryEntryIds = useMemo<ReadonlyMap<string, string>>(() => {
    const result = new Map<string, string>();
    if (denied) return result;
    const memberships = new Map(
      backendBooks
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
  }, [backendBooks, denied, mergedBooks, sharesBackend]);
  const { refresh: refreshCore } = core.actions;
  const { refetch: refetchLocal } = local;
  const refresh = useCallback(async () => {
    const [backend] = await Promise.all([
      refreshCore(),
      refetchLocal(),
      refetchDownloads(),
    ]);
    // A successful local Query reread is not a successful remote sync. Surface
    // only the business owner's known safe error, never raw transport details.
    if (backend.isError)
      throw backend.error instanceof CacheReadError ||
        backend.error instanceof LocalDataError
        ? backend.error
        : new CacheReadError("unavailable");
  }, [refreshCore, refetchDownloads, refetchLocal]);
  const hasContent = Boolean(
    mergedBooks.length > 0 ||
    core.data.hasContent ||
    (localData?.catalog && !sharesBackend),
  );
  const pending =
    core.data.isLoading ||
    (core.data.coverage !== "complete" && core.data.isRefreshing) ||
    (!sharesBackend && Boolean(scope) && local.isPending) ||
    (downloadsEnabled && downloadsPending);
  const isComplete =
    core.data.coverage === "complete" &&
    (sharesBackend || !scope || localData !== undefined) &&
    (!downloadsEnabled || downloadRecords !== undefined);
  return {
    data: {
      books: mergedBooks,
      removableLibraryEntryIds,
      hasContent,
      isLoading: !denied && mergedBooks.length === 0 && pending,
      isRefreshing:
        core.data.isRefreshing || local.isFetching || downloads.isFetching,
      isComplete,
      failure: core.data.failure ?? local.error ?? downloads.error,
      scope,
    },
    actions: { refresh },
  };
}
