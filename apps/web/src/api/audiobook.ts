import type {
  AudiobookBook,
  AudiobookChapter,
  AudiobookFeedPreview,
  AudiobookMediaAccess,
  AudiobookTrackMediaAccess,
  AudiobookTrackTranscript,
} from "@lumoralingo/api";
import { apiDelete, apiGet, apiPost, apiPut } from "./auth";
import {
  desktopLocalAudiobookSharesActiveBackend,
  tryGetDesktopLocalAudiobookBundle,
  tryGetDesktopLocalAudiobookCatalogSnapshot,
} from "./audiobookLocalContent";

export type AudiobookAvailability = "local" | "remote";

export type RssAudiobookChapter = AudiobookChapter;
export type RssAudiobookFeedPreview = AudiobookFeedPreview;
export type RssAudiobookBook = AudiobookBook;
export type AudiobookContentOrigin = AudiobookAvailability | "auto";

export interface AudiobookLibraryItem {
  id: string;
  title: string;
  author?: string;
  narrator?: string;
  description?: string;
  has_subtitles?: boolean;
  track_count?: number;
  transcript_status?: string;
  track_statuses?: Record<number, string>;
  cover_image_url?: string | null;
  publisher?: string;
  subscribed?: boolean;
  feed_id?: number;
  source_kind?: "operator" | "managed" | "rss";
  provenance_label?: string;
  /** Explicit cross-plane identity from metadata.json. */
  canonical_id?: string;
  /** Stable key for rendering entries whose book IDs collide across planes. */
  catalog_key: string;
  /** Media planes on which this exact catalog entry is available. */
  availability: AudiobookAvailability[];
  /** Adapter selection to retain when opening this catalog entry. */
  origin: AudiobookContentOrigin;
  [key: string]: unknown;
}

type RemoteCatalogResult =
  { ok: true; payload: unknown } | { ok: false; error: unknown };

function normalizeCanonicalId(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function catalogKey(origin: AudiobookAvailability, bookId: string): string {
  return `${origin}:${encodeURIComponent(bookId)}`;
}

function normalizeCatalog(
  payload: unknown,
  origin: AudiobookAvailability,
): AudiobookLibraryItem[] {
  if (!Array.isArray(payload)) {
    return [];
  }

  return payload.flatMap((value) => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      return [];
    }

    const raw = value as Record<string, unknown>;
    const id = typeof raw.id === "string" ? raw.id.trim() : "";
    if (!id) {
      return [];
    }

    const title =
      typeof raw.title === "string" && raw.title.trim() ? raw.title.trim() : id;
    const canonicalId = normalizeCanonicalId(raw.canonical_id);

    return [
      {
        ...raw,
        id,
        title,
        ...(canonicalId ? { canonical_id: canonicalId } : {}),
        catalog_key: catalogKey(origin, id),
        availability: [origin],
        origin,
      } as AudiobookLibraryItem,
    ];
  });
}

export function normalizeSharedActiveBackendCatalog(
  payload: unknown,
): AudiobookLibraryItem[] {
  return normalizeCatalog(payload, "local").map((item) => {
    if (
      item.managed !== true &&
      item.source_kind !== "managed" &&
      item.source_kind !== "rss"
    )
      return { ...item, origin: "auto" };
    // Managed uploads and RSS subscriptions require authenticated chapter/media
    // access even when the active backend is the local sidecar.
    return {
      ...item,
      catalog_key: catalogKey("remote", item.id),
      availability: ["remote"],
      origin: "remote",
    };
  });
}

export interface DesktopLocalAudiobookCatalog {
  items: AudiobookLibraryItem[];
  sharesActiveBackend: boolean;
}

export async function listDesktopLocalAudiobooks(
  options?: RequestInit,
): Promise<DesktopLocalAudiobookCatalog | null> {
  const snapshot = await tryGetDesktopLocalAudiobookCatalogSnapshot(
    "/api/content/audiobook/",
    options,
  );
  if (!snapshot || !Array.isArray(snapshot.catalog)) {
    return null;
  }

  return {
    items: snapshot.sharesActiveBackend
      ? normalizeSharedActiveBackendCatalog(snapshot.catalog)
      : normalizeCatalog(snapshot.catalog, "local"),
    sharesActiveBackend: snapshot.sharesActiveBackend,
  };
}

export function getAudiobookMirrorKey(item: {
  id: string;
  canonical_id?: string;
  track_count?: number;
}): string | null {
  // A matching folder name alone is not proof that two media items are the
  // same book. Merge only when both planes publish an explicit identity and
  // retain the same playable book ID/track contract.
  return item.canonical_id &&
    typeof item.track_count === "number" &&
    Number.isInteger(item.track_count) &&
    item.track_count > 0
    ? `${encodeURIComponent(item.id)}:${encodeURIComponent(item.canonical_id)}:${item.track_count}`
    : null;
}

export function mergeAudiobookCatalogs(
  localCatalog: unknown,
  remoteCatalog: unknown,
): AudiobookLibraryItem[] {
  const localItems = normalizeCatalog(localCatalog, "local");
  const remoteItems = normalizeCatalog(remoteCatalog, "remote");
  const remoteByIdentity = new Map<string, AudiobookLibraryItem>();

  for (const item of remoteItems) {
    const key = getAudiobookMirrorKey(item);
    if (key) {
      remoteByIdentity.set(key, item);
    }
  }

  const consumedRemoteKeys = new Set<string>();
  const mergedItems = localItems.map((localItem) => {
    const key = getAudiobookMirrorKey(localItem);
    const remoteItem = key ? remoteByIdentity.get(key) : undefined;
    if (!key || !remoteItem) {
      return localItem;
    }

    consumedRemoteKeys.add(key);
    return {
      ...remoteItem,
      ...localItem,
      cover_image_url:
        localItem.cover_image_url || remoteItem.cover_image_url || null,
      catalog_key: `both:${key}`,
      availability: ["local", "remote"],
      origin: "auto",
    } as AudiobookLibraryItem;
  });

  for (const remoteItem of remoteItems) {
    const key = getAudiobookMirrorKey(remoteItem);
    if (!key || !consumedRemoteKeys.has(key)) {
      mergedItems.push(remoteItem);
    }
  }

  return mergedItems;
}

export function normalizeAudiobookContentOrigin(
  value: unknown,
): AudiobookContentOrigin {
  return value === "local" || value === "remote" || value === "auto"
    ? value
    : "auto";
}

export function getAudiobookScopedContentId(
  bookId: string,
  origin: AudiobookContentOrigin,
): string {
  return origin === "local" ? `@device-local/${bookId}` : bookId;
}

export function buildAudiobookSourceId(
  bookId: string,
  unitIndex: number,
  origin: AudiobookContentOrigin,
): string {
  const scopedBookId = getAudiobookScopedContentId(bookId, origin);
  const sourceItemId =
    origin === "local" ? encodeURIComponent(scopedBookId) : scopedBookId;
  return `audiobook:${sourceItemId}:${Math.max(0, Math.floor(unitIndex))}`;
}

export function buildAudiobookPlaybackPath(
  bookId: string,
  origin: AudiobookContentOrigin,
  mode: "casual" | "timeline" = "casual",
  track?: number,
): string {
  const path =
    mode === "timeline"
      ? `/player/audiobook/${encodeURIComponent(bookId)}`
      : `/audiobook/${encodeURIComponent(bookId)}`;
  const params = new URLSearchParams({ origin });
  if (typeof track === "number" && Number.isFinite(track)) {
    params.set("track", String(Math.max(0, Math.floor(track))));
  }
  return `${path}?${params.toString()}`;
}

function progressOrigin(origin: AudiobookContentOrigin): AudiobookAvailability {
  // "auto" represents an explicitly mirrored entry or a legacy route. Its
  // progress remains on the remote identity so Mobile and Desktop stay synced.
  return origin === "local" ? "local" : "remote";
}

/**
 * Transcribe an audiobook track.
 * @param {string} bookId - The ID of the audiobook.
 * @param {number} trackIndex - The track index to transcribe.
 * @param {boolean} force - Whether to force re-transcription if subtitles exist.
 */
export const transcribeAudiobook = async (
  bookId: string,
  trackIndex = 0,
  force = false,
  transcriptionRemoteUrl?: string,
  origin: AudiobookContentOrigin = "auto",
) => {
  if (
    origin === "local" &&
    !(await desktopLocalAudiobookSharesActiveBackend())
  ) {
    throw new Error(
      "Transcription isn't available for a book stored on this device while the active account uses another server.",
    );
  }

  const remoteUrl = transcriptionRemoteUrl?.trim();
  return apiPost(
    `/api/content/audiobook/${encodeURIComponent(bookId)}/transcribe?track=${trackIndex}`,
    remoteUrl ? { force, remote_url: remoteUrl } : { force },
  );
};

/**
 * Get audiobook details from the selected media plane.
 */
export const getAudiobook = async (
  bookId: string,
  track = 0,
  origin: AudiobookContentOrigin = "auto",
) => {
  const path = `/api/content/audiobook/${encodeURIComponent(bookId)}?track=${track}`;

  if (origin !== "remote") {
    const localBundle = await tryGetDesktopLocalAudiobookBundle(path);
    if (localBundle !== null) {
      return localBundle;
    }
    if (origin === "local") {
      throw new Error("This audiobook is no longer available on this device.");
    }
  }

  return apiGet(path);
};

/**
 * List the remote account catalog plus the independent Desktop media plane.
 * Either plane may fail without hiding a successful result from the other.
 */
export const listAudiobooks = async (): Promise<AudiobookLibraryItem[]> => {
  const path = "/api/content/audiobook/library?limit=200&offset=0";

  if (await desktopLocalAudiobookSharesActiveBackend()) {
    try {
      // Prefer the authenticated catalog: the unauthenticated loopback plane
      // intentionally excludes user-managed uploads.
      const payload = (await apiGet(path)) as { items?: unknown };
      return normalizeSharedActiveBackendCatalog(payload?.items);
    } catch (error) {
      const sharedCatalog = await listDesktopLocalAudiobooks();
      if (sharedCatalog) return sharedCatalog.items;
      throw error;
    }
  }

  const remotePromise: Promise<RemoteCatalogResult> = apiGet(path).then(
    (payload) => ({
      ok: true,
      payload: (payload as { items?: unknown } | null)?.items,
    }),
    (error: unknown) => ({ ok: false, error }),
  );

  const [localCatalog, remoteResult] = await Promise.all([
    listDesktopLocalAudiobooks(),
    remotePromise,
  ]);

  if (localCatalog?.sharesActiveBackend) {
    return remoteResult.ok
      ? normalizeSharedActiveBackendCatalog(remoteResult.payload)
      : localCatalog.items;
  }

  if (!remoteResult.ok) {
    if (localCatalog) {
      return localCatalog.items;
    }
    throw remoteResult.error;
  }

  return mergeAudiobookCatalogs(
    localCatalog?.items ?? null,
    remoteResult.payload,
  );
};

export async function previewAudiobookFeed(feedUrl: string) {
  return apiPost("/api/content/audiobook/feeds/preview", {
    feed_url: feedUrl,
  }) as Promise<RssAudiobookFeedPreview>;
}

export async function subscribeAudiobookFeed(
  feedUrl: string,
  preview: RssAudiobookFeedPreview,
) {
  return apiPost("/api/content/audiobook/subscriptions", {
    feed_url: feedUrl,
    preview_revision: preview.preview_revision,
    preview_token: preview.preview_token,
  }) as Promise<{
    status: "subscribed" | "already_subscribed";
    feed_id: number;
    book: RssAudiobookBook;
  }>;
}

export async function unsubscribeAudiobookFeed(feedId: number) {
  return apiDelete(
    `/api/content/audiobook/subscriptions/${Math.max(1, Math.trunc(feedId))}`,
  );
}

export async function getAudiobookBookDetails(
  bookId: string,
  origin: AudiobookContentOrigin = "auto",
  options?: RequestInit,
): Promise<AudiobookBook> {
  const path = `/api/content/audiobook/books/${encodeURIComponent(bookId)}`;
  if (origin !== "remote" && !bookId.startsWith("rss-")) {
    const local = await tryGetDesktopLocalAudiobookBundle<AudiobookBook>(
      path,
      options,
    );
    if (local) return local;
    if (origin === "local") throw new Error("Local audiobook is unavailable");
  }
  if (origin === "local") throw new Error("Local audiobook is unavailable");
  return apiGet(path, options) as Promise<AudiobookBook>;
}

export async function getAudiobookChapterMediaAccess(
  book: AudiobookBook,
  chapter: AudiobookChapter,
  origin: AudiobookContentOrigin,
  options?: RequestInit,
): Promise<{
  audio_url: string;
  expires_in: number | null;
  media_revision?: string | null;
}> {
  if (origin !== "remote" && book.source_kind !== "rss") {
    const local = await tryGetDesktopLocalAudiobookBundle<{
      audio_url?: string;
    }>(
      `/api/content/audiobook/${encodeURIComponent(book.id)}?track=${chapter.track_index}`,
      options,
    );
    if (local?.audio_url)
      return { audio_url: local.audio_url, expires_in: null };
    if (origin === "local") throw new Error("Local audiobook is unavailable");
  }
  if (origin === "local") throw new Error("Local audiobook is unavailable");
  if (book.source_kind === "rss" || book.id.startsWith("rss-")) {
    return getRssAudiobookMediaAccess(book.id, chapter.track_id, options);
  }
  return apiGet(
    `/api/content/audiobook/${encodeURIComponent(book.id)}/media-access?track=${chapter.track_index}`,
    options,
  ) as Promise<AudiobookMediaAccess>;
}

export async function getRssAudiobookBook(bookId: string) {
  return apiGet(
    `/api/content/audiobook/books/${encodeURIComponent(bookId)}`,
  ) as Promise<RssAudiobookBook>;
}

export async function refreshRssAudiobookChapterMedia(
  bookId: string,
  trackId: string,
  options?: RequestInit,
) {
  return apiPost(
    `/api/content/audiobook/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(trackId)}/refresh-media`,
    {},
    options,
  ) as Promise<AudiobookTrackMediaAccess>;
}

export async function getRssAudiobookMediaAccess(
  bookId: string,
  trackId: string,
  options?: RequestInit,
) {
  return apiGet(
    `/api/content/audiobook/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(trackId)}/media-access`,
    options,
  ) as Promise<AudiobookTrackMediaAccess>;
}

export async function getRssAudiobookTranscript(
  bookId: string,
  trackId: string,
  options?: RequestInit,
) {
  return apiGet(
    `/api/content/audiobook/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(trackId)}/transcription`,
    options,
  ) as Promise<AudiobookTrackTranscript>;
}

export async function transcribeRssAudiobookTrack(
  bookId: string,
  trackId: string,
  force = false,
) {
  return apiPost(
    `/api/content/audiobook/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(trackId)}/transcribe`,
    { force },
  );
}

export interface AudiobookProgressPayload {
  track_index?: number;
  track_id?: string;
  media_revision?: string;
  position_seconds?: number;
  duration_seconds?: number;
  is_finished?: boolean;
  last_mode?: "casual" | "timeline" | "listen" | "intensive";
  progress_event_id?: string;
  if_updated_at?: string;
}

export const getAudiobookProgress = async (
  bookId: string,
  origin: AudiobookContentOrigin = "auto",
  options?: RequestInit,
) => {
  const params = new URLSearchParams({ origin: progressOrigin(origin) });
  return apiGet(
    `/api/content/audiobook/${encodeURIComponent(bookId)}/progress?${params.toString()}`,
    options,
  );
};

export const saveAudiobookProgress = async (
  bookId: string,
  payload: AudiobookProgressPayload,
  origin: AudiobookContentOrigin = "auto",
) => {
  const params = new URLSearchParams({ origin: progressOrigin(origin) });
  return apiPut(
    `/api/content/audiobook/${encodeURIComponent(bookId)}/progress?${params.toString()}`,
    payload,
  );
};
