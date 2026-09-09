import {
  getAudiobookMirrorKey,
  listDesktopLocalAudiobooks,
  type AudiobookAvailability,
  type AudiobookContentOrigin,
  type AudiobookLibraryItem,
} from "./audiobook";
import { desktopLocalAudiobookSharesActiveBackend } from "./audiobookLocalContent";
import { apiGet, authFetch } from "./auth";
import {
  navigationContinueResource,
  navigationSummaryResource,
  type CacheReadResult,
  type NavigationCollection,
  type NavigationPreview,
} from "@lumoralingo/shared/client-cache";
import { getWebClientCache } from "../lib/webClientCache";
import { getWebI18nRuntime } from "../i18n/webI18n";
import { isDesktopRuntime } from "../utils/desktopBridge";

type SourceSummaryCollectionId =
  "reading" | "podcast" | "audiobook" | "visual-reading";

type SourceSummaryPreviewItem = {
  id: string;
  source_type: NavigationPreview["source_type"];
  item_id: string;
  title: string;
  subtitle?: string | null;
  cover_url?: string | null;
  thumbnail_url?: string | null;
  summary?: string | null;
  stat?: string | null;
  canonical_id?: string | null;
  track_count?: number | null;
  audiobook_origin?: AudiobookContentOrigin;
  audiobook_availability?: AudiobookAvailability[];
};

type SourceSummaryResponse = {
  schema_version: string;
  collections: Record<
    SourceSummaryCollectionId,
    { count: number; previews: SourceSummaryPreviewItem[] }
  >;
};

function emptySourceSummary(): SourceSummaryResponse {
  return {
    schema_version: "1.0",
    collections: {
      reading: { count: 0, previews: [] },
      podcast: { count: 0, previews: [] },
      audiobook: { count: 0, previews: [] },
      "visual-reading": { count: 0, previews: [] },
    },
  };
}

type ContinueItem = {
  id: string;
  source_type: "epub" | "pdf" | "podcast" | "audiobook" | "comic";
  content_id: string;
  source_id?: string;
  mode:
    | "reading"
    | "sentence_study"
    | "podcast_normal"
    | "podcast_intensive"
    | "audiobook_casual"
    | "audiobook_timeline"
    | "visual_reading";
  title: string;
  subtitle?: string;
  chapter_title?: string | null;
  cover_image_url?: string | null;
  progress_percent?: number | null;
  native_progress_label?: string | null;
  updated_at?: string | null;
  path: string;
  source_collection_id?: SourceSummaryCollectionId;
  source_card_id?: string;
};

export interface NavigationReadOptions<T> {
  signal?: AbortSignal;
  force?: boolean;
  /** Called for usable local data and again after online validation. */
  onData?: (result: CacheReadResult<T>) => void;
}

export const getEpubCatalog = async () => {
  return apiGet("/api/content/catalog/epub");
};

export const getComicCatalog = async () => {
  return apiGet("/api/content/catalog/comic");
};

function retainAudiobookContinueOrigin(item: ContinueItem): ContinueItem {
  if (
    item.source_type !== "audiobook" ||
    /(?:^|[?&])origin=(?:local|remote|auto)(?:&|$)/.test(item.path)
  ) {
    return item;
  }

  const isDeviceLocal =
    item.id.startsWith("audiobook:local:") ||
    item.source_card_id?.startsWith("audiobook:local:") ||
    item.content_id.startsWith("@device-local/");
  const hashIndex = item.path.indexOf("#");
  const path = hashIndex >= 0 ? item.path.slice(0, hashIndex) : item.path;
  const hash = hashIndex >= 0 ? item.path.slice(hashIndex) : "";
  const separator = path.includes("?") ? "&" : "?";

  return {
    ...item,
    // Older account backends emitted origin-less audiobook routes. Those
    // cursors belong to the active backend, so explicitly retain the remote
    // adapter instead of allowing Desktop's local-first legacy fallback.
    path: `${path}${separator}origin=${isDeviceLocal ? "local" : "remote"}${hash}`,
  };
}

export const getContinueItems = async (
  read?: NavigationReadOptions<{ items: ContinueItem[] }>,
) => {
  const cache = getWebClientCache();
  if (read && cache.getScope()) {
    const resource = navigationContinueResource(authFetch, {
      includeDeviceLocal: isDesktopRuntime(),
      locale: getWebI18nRuntime().locale,
    });
    const publish = (result: CacheReadResult<{ items: ContinueItem[] }>) =>
      read.onData?.({
        ...result,
        data: { items: result.data.items.map(retainAudiobookContinueOrigin) },
      });
    const result = await cache.read(resource, { ...read, onCached: publish });
    publish(result);
    return { items: result.data.items.map(retainAudiobookContinueOrigin) };
  }
  const params = new URLSearchParams({ limit: "20" });
  if (isDesktopRuntime()) {
    params.set("include_device_local", "true");
  }
  const suffix = `?${params.toString()}`;
  const response = (await apiGet(`/api/content/continue${suffix}`)) as {
    items: ContinueItem[];
  };
  return {
    ...response,
    items: response.items.map(retainAudiobookContinueOrigin),
  };
};

function audiobookAvailabilityLabel(
  availability: AudiobookAvailability[],
): string {
  const isLocal = availability.includes("local");
  const isRemote = availability.includes("remote");
  return isLocal && isRemote
    ? "This computer + remote server"
    : isLocal
      ? "This computer"
      : "Remote server";
}

function audiobookPreviewFromCatalog(
  item: AudiobookLibraryItem,
): SourceSummaryPreviewItem {
  return {
    id:
      item.origin === "local"
        ? `audiobook:local:${item.id}`
        : `audiobook:${item.id}`,
    source_type: "audiobook",
    item_id: item.id,
    title: item.title,
    subtitle: audiobookAvailabilityLabel(item.availability),
    cover_url: item.cover_image_url,
    summary: item.description || "Audiobook with saved listening progress.",
    stat:
      typeof item.track_count === "number"
        ? `${item.track_count} ${item.track_count === 1 ? "track" : "tracks"}`
        : "Ready",
    canonical_id: item.canonical_id,
    track_count: item.track_count,
    audiobook_origin: item.origin,
    audiobook_availability: item.availability,
  };
}

export function mergeDesktopAudiobooksIntoSourceSummary(
  summary: SourceSummaryResponse,
  catalog: AudiobookLibraryItem[],
  options?: { previewLimit?: number; sharesActiveBackend?: boolean },
): SourceSummaryResponse {
  const currentCollection = summary.collections?.audiobook;
  if (!currentCollection) {
    return summary;
  }

  const previewLimit = Math.max(
    0,
    Math.floor(options?.previewLimit ?? currentCollection.previews.length),
  );
  if (options?.sharesActiveBackend) {
    // The indexed source summary already describes this same media plane.
    return summary;
  }

  const remotePreviews = currentCollection.previews.map((preview) => {
    const availability = preview.audiobook_availability ?? ["remote"];
    return {
      ...preview,
      subtitle: audiobookAvailabilityLabel(availability),
      audiobook_origin: preview.audiobook_origin ?? "remote",
      audiobook_availability: availability,
    };
  });
  const remoteByIdentity = new Map<string, SourceSummaryPreviewItem>();
  for (const preview of remotePreviews) {
    const key = getAudiobookMirrorKey({
      id: preview.item_id,
      canonical_id: preview.canonical_id?.trim() || undefined,
      track_count: preview.track_count ?? undefined,
    });
    if (key) {
      remoteByIdentity.set(key, preview);
    }
  }

  const consumedRemoteKeys = new Set<string>();
  const localPreviews = catalog.map((item) => {
    const key = getAudiobookMirrorKey(item);
    const remotePreview = key ? remoteByIdentity.get(key) : undefined;
    if (!key || !remotePreview) {
      return audiobookPreviewFromCatalog(item);
    }

    consumedRemoteKeys.add(key);
    const mergedPreview = audiobookPreviewFromCatalog({
      ...item,
      availability: ["local", "remote"],
      origin: "auto",
    });
    return {
      ...remotePreview,
      ...mergedPreview,
      cover_url: mergedPreview.cover_url || remotePreview.cover_url,
      thumbnail_url: mergedPreview.thumbnail_url || remotePreview.thumbnail_url,
    };
  });
  const remainingRemotePreviews = remotePreviews.filter((preview) => {
    const key = getAudiobookMirrorKey({
      id: preview.item_id,
      canonical_id: preview.canonical_id?.trim() || undefined,
      track_count: preview.track_count ?? undefined,
    });
    return !key || !consumedRemoteKeys.has(key);
  });

  return {
    ...summary,
    collections: {
      ...summary.collections,
      audiobook: {
        count:
          currentCollection.count + catalog.length - consumedRemoteKeys.size,
        previews: [...localPreviews, ...remainingRemotePreviews].slice(
          0,
          previewLimit,
        ),
      },
    },
  };
}

export const getSourceSummary = async (
  options?: {
    collection?: string;
    previewLimit?: number;
  },
  read?: NavigationReadOptions<SourceSummaryResponse>,
) => {
  const params = new URLSearchParams();
  if (options?.collection) params.set("collection", options.collection);
  if (typeof options?.previewLimit === "number") {
    params.set("preview_limit", String(options.previewLimit));
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  const cache = getWebClientCache();
  const summaryPromise: Promise<SourceSummaryResponse> =
    read && cache.getScope()
      ? cache
          .read(
            navigationSummaryResource(authFetch, {
              collection: options?.collection as
                NavigationCollection | undefined,
              previewLimit: options?.previewLimit,
              locale: getWebI18nRuntime().locale,
            }),
            { ...read, onCached: read.onData },
          )
          .then((result) => {
            read.onData?.(result);
            return result.data;
          })
      : apiGet(`/api/content/source-summary${suffix}`);
  if (
    !isDesktopRuntime() ||
    (options?.collection && options.collection !== "audiobook")
  ) {
    return summaryPromise;
  }

  const localCatalogPromise = desktopLocalAudiobookSharesActiveBackend().then(
    (sharesActiveBackend) =>
      sharesActiveBackend ? null : listDesktopLocalAudiobooks(),
  );
  const isFullAudiobookRequest =
    options?.collection === "audiobook" && options.previewLimit === 5000;
  const fullAudiobookSummaryPromise = localCatalogPromise.then((catalog) => {
    if (!catalog) {
      return null;
    }
    if (isFullAudiobookRequest) {
      return summaryPromise;
    }
    // Persist only the backend entity, never this device's merged overlay.
    if (read && cache.getScope()) {
      return cache
        .read(
          navigationSummaryResource(authFetch, {
            collection: "audiobook",
            previewLimit: 5000,
            locale: getWebI18nRuntime().locale,
          }),
          { force: read.force, signal: read.signal },
        )
        .then((result) => result.data);
    }
    return apiGet(
      "/api/content/source-summary?collection=audiobook&preview_limit=5000",
    ) as Promise<SourceSummaryResponse>;
  });
  const [summaryResult, localCatalogResult, fullAudiobookSummaryResult] =
    await Promise.all([
      summaryPromise.then(
        (summary) => ({ ok: true as const, summary }),
        (error: unknown) => ({ ok: false as const, error }),
      ),
      localCatalogPromise.then(
        (catalog) => ({ ok: true as const, catalog }),
        () => ({ ok: false as const, catalog: null }),
      ),
      fullAudiobookSummaryPromise.then(
        (summary) => ({ ok: true as const, summary }),
        () => ({ ok: false as const, summary: null }),
      ),
    ]);
  const localCatalog = localCatalogResult.ok
    ? localCatalogResult.catalog
    : null;
  const fullAudiobookCollection = fullAudiobookSummaryResult.ok
    ? fullAudiobookSummaryResult.summary?.collections.audiobook
    : null;
  const withFullAudiobookCollection = (
    summary: SourceSummaryResponse,
  ): SourceSummaryResponse =>
    fullAudiobookCollection
      ? {
          ...summary,
          collections: {
            ...summary.collections,
            audiobook: fullAudiobookCollection,
          },
        }
      : summary;
  const previewLimit = options?.previewLimit ?? 3;

  if (!summaryResult.ok) {
    if (!localCatalog?.items.length) {
      throw summaryResult.error;
    }
    return mergeDesktopAudiobooksIntoSourceSummary(
      withFullAudiobookCollection(emptySourceSummary()),
      localCatalog.items,
      { previewLimit },
    );
  }
  if (!localCatalog) {
    return summaryResult.summary;
  }
  return mergeDesktopAudiobooksIntoSourceSummary(
    withFullAudiobookCollection(summaryResult.summary),
    localCatalog.items,
    {
      previewLimit,
      sharesActiveBackend: localCatalog.sharesActiveBackend,
    },
  );
};

export const getPodcastFeeds = async () => {
  return apiGet("/api/podcast/feeds");
};

export const getEpubUnitsWithStatus = async (bookId: string) => {
  const params = new URLSearchParams({
    item_id: bookId,
    include_status: "true",
  });
  return apiGet(`/api/content/units/epub?${params.toString()}`);
};
