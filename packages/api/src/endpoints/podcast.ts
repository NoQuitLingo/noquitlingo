import {
  apiGet,
  apiPost,
  apiDelete,
  apiPatch,
  authFetch,
  authService,
  AuthRuntimeChangedError,
  throwIfRequestAborted,
  apiErrorFromResponse,
  type ApiRequestInit,
  type FetchImplementation,
} from "../auth";

import { runWithRequestDeadline } from "../requestDeadline";
import type { components, operations } from "../schema";

export type PodcastAlignmentRequest =
  operations["align_transcript_api_podcast_episode__episode_id__align_transcript_post"]["requestBody"]["content"]["application/json"];
export type PodcastAlignmentResponse =
  components["schemas"]["PodcastAlignmentResponse"];
export type PodcastRecentTranscriptionRequest =
  operations["transcribe_recent_audio_api_podcast_episode__episode_id__transcribe_recent_post"]["requestBody"]["content"]["application/json"];
export type PodcastRecentTranscriptionResponse =
  components["schemas"]["PodcastRecentTranscriptionResponse"];
export type PodcastPreparedAudio =
  components["schemas"]["PodcastPreparedAudio"];
export type PodcastRecentQuestionRequest =
  components["schemas"]["PodcastRecentQuestionRequest"];

export function resolveClientTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone?.trim() || "UTC";
  } catch {
    return "UTC";
  }
}

export type PodcastArtworkVariant = "thumb" | "large";

export type PodcastFeedArtworkPath =
  `/api/podcast/feed/${number}/artwork?variant=${PodcastArtworkVariant}`;

export type PodcastEpisodeArtworkPath =
  `/api/podcast/episode/${number}/artwork?variant=${PodcastArtworkVariant}`;

function validatePodcastArtworkPath(
  resourceId: number,
  resourceName: "feedId" | "episodeId",
  variant: PodcastArtworkVariant,
) {
  if (!Number.isSafeInteger(resourceId) || resourceId <= 0) {
    throw new RangeError(`${resourceName} must be a positive safe integer`);
  }
  if (variant !== "thumb" && variant !== "large") {
    throw new RangeError('variant must be "thumb" or "large"');
  }
}

export function buildPodcastFeedArtworkPath(
  feedId: number,
  variant: PodcastArtworkVariant = "thumb",
): PodcastFeedArtworkPath {
  validatePodcastArtworkPath(feedId, "feedId", variant);
  return `/api/podcast/feed/${feedId}/artwork?variant=${variant}`;
}

export function buildPodcastEpisodeArtworkPath(
  episodeId: number,
  variant: PodcastArtworkVariant = "thumb",
): PodcastEpisodeArtworkPath {
  validatePodcastArtworkPath(episodeId, "episodeId", variant);
  return `/api/podcast/episode/${episodeId}/artwork?variant=${variant}`;
}

export interface PodcastDiscoveryCategory {
  slug: string;
  name: string;
}

export interface PodcastArtworkResource {
  thumbnail_url?: string | null;
  image_url?: string | null;
  version?: string | null;
}

export interface PodcastDiscoveryEntry {
  title: string;
  rss_url: string;
  author?: string | null;
  artwork_url?: string | null;
  artwork?: PodcastArtworkResource | null;
  description?: string | null;
  categories: PodcastDiscoveryCategory[];
  language?: string | null;
  episode_count?: number | null;
  explicit?: boolean | null;
  is_subscribed: boolean;
  /** @deprecated Discovery identity is rss_url. */
  itunes_id?: number | null;
  /** @deprecated Use categories. */
  genre?: string | null;
}

/** @deprecated Use PodcastDiscoveryEntry. Keep legacy callers permissive. */
export type ItunesSearchResult = Partial<PodcastDiscoveryEntry> &
  Pick<PodcastDiscoveryEntry, "title">;

export interface PodcastCategory {
  slug: string;
  name: string;
  /** @deprecated Use slug. */
  id: string;
}

export interface PodcastFeed {
  id: number;
  title: string;
  description?: string;
  author?: string;
  image_url?: string;
  rss_url: string;
  website_url?: string;
  episode_count?: number;
  category?: string;
  episode_import_status?: components["schemas"]["FeedResponse"]["episode_import_status"];
}

export interface PodcastEpisode {
  id: number;
  guid: string;
  title: string;
  feed_title?: string;
  description?: string;
  audio_url: string;
  duration_seconds?: number;
  image_url?: string;
  published_at?: string;
  transcript_status: string;
  /** Saved metadata may have no progress observation; resume uses its owner. */
  position_seconds?: number;
  /** Timestamp of the progress observation, not of this metadata request. */
  position_updated_at_ms?: number | null;
  progress_percent?: number | null;
  is_finished?: boolean;
}

export interface FeedDetailResponse {
  feed: PodcastFeed;
  episodes: PodcastEpisode[];
  is_subscribed: boolean;
  total_episodes: number;
}

export interface PodcastPlayerSegment {
  type: "audio_segment";
  text: string;
  start_time: number;
  end_time: number;
  timed_spans?: components["schemas"]["TranscriptTimedSpan"][];
  sentences?: string[];
}

export interface PodcastPlayerBundle {
  id: string;
  source_type: string;
  title: string;
  audio_url?: string;
  blocks: PodcastPlayerSegment[];
  metadata?: {
    feed_title?: string;
    position_seconds?: number;
    [key: string]: unknown;
  };
}

export interface PodcastFavoriteItem {
  episode: PodcastEpisode;
  feed: {
    id: number;
    title: string;
    image_url?: string | null;
  };
  favorited_at?: string;
}

export interface PodcastRecentlyPlayedItem {
  episode: Pick<
    PodcastEpisode,
    | "id"
    | "title"
    | "audio_url"
    | "duration_seconds"
    | "image_url"
    | "position_seconds"
    | "progress_percent"
    | "is_finished"
  >;
  feed: {
    id: number;
    title: string;
    image_url?: string | null;
  };
  last_played_at?: string | null;
}

export interface PodcastPlaylistItem {
  episode_id: number;
  added_at: string;
}

export interface PodcastPlaylist {
  id: string;
  name: string;
  is_default?: boolean;
  created_at: string;
  updated_at: string;
  items: PodcastPlaylistItem[];
}

export interface PodcastListReadOptions {
  localOnly?: boolean;
  refresh?: boolean;
}
export type PodcastListCommand =
  | { kind: "favorite"; action: "set"; episode_id: number; favorite: boolean }
  | {
      kind: "playlist";
      action: "create" | "rename";
      playlist_id: string;
      name: string;
    }
  | { kind: "playlist"; action: "delete"; playlist_id: string }
  | {
      kind: "playlist";
      action: "add" | "remove";
      playlist_id: string;
      episode_id: number;
    }
  | {
      kind: "playlist";
      action: "move";
      playlist_id: string;
      episode_id: number;
      direction: "up" | "down";
    };
export interface LocalPodcastLists {
  favoriteIds(): Promise<number[]>;
  favorites(limit: number, offset: number): Promise<PodcastFavoriteItem[]>;
  playlists(options?: PodcastListReadOptions): Promise<PodcastPlaylist[]>;
  playlist(id: string): Promise<PodcastPlaylist>;
  create(name: string): Promise<PodcastPlaylist>;
  edit(
    command: PodcastListCommand,
    record?: PodcastRecordInput,
  ): Promise<PodcastPlaylist | undefined>;
}
let localPodcastLists: LocalPodcastLists | undefined;
export function bindLocalPodcastLists(owner: LocalPodcastLists) {
  localPodcastLists = owner;
  return () => {
    if (localPodcastLists === owner) localPodcastLists = undefined;
  };
}

export interface PodcastTranscriptionJobResponse {
  status: string;
  message: string;
  job_id?: string | null;
}

export interface PodcastTranscriptionJobState {
  id: string;
  episode_id: number;
  status: string;
  trigger?: string | null;
  provider?: string | null;
  error_code?: string | null;
  error_message?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface PodcastTranscriptionJobsBatchResponse {
  jobs: Record<number, PodcastTranscriptionJobState>;
  transcripts: Record<number, { revision: string; available: boolean }>;
}

export interface PodcastPlaybackTokenItem {
  episode_id: number;
  media_token: string;
  expires_in: number;
}

export interface PodcastPlaybackTokenBatchResponse {
  tokens: PodcastPlaybackTokenItem[];
}

export interface StartMobileTranscriptionJobOptions {
  fileUri: string;
  fileName?: string;
  force?: boolean;
  sourceHash?: string;
}

export type ListeningMode = "normal" | "intensive";

export type PodcastEpisodeProgressFilter = "all" | "unfinished" | "finished";

export interface PodcastPlaybackSourceOrder {
  progress_filter?: PodcastEpisodeProgressFilter;
  query?: string;
}

export type PodcastPlaybackContext = { orderMode?: "ordered" | "shuffle" } & (
  | { mode: "single"; sourceName?: string }
  | {
      mode: "channel";
      feedId: number;
      feedTitle?: string;
      sourceName?: string;
      sourceOrder?: PodcastPlaybackSourceOrder;
      queue?: PodcastEpisode[];
    }
  | {
      mode: "playlist";
      playlistId: string;
      playlistName?: string;
      sourceName?: string;
      sourceOrder?: PodcastPlaybackSourceOrder;
      queue?: PodcastEpisode[];
    }
);

export interface PodcastCurrentListItem {
  episode: PodcastEpisode;
  feed: PodcastFeed;
}

export interface PodcastCurrentListResponse {
  source_type: "single" | "channel" | "playlist";
  source_id?: string | null;
  source_name?: string | null;
  source_order?: PodcastPlaybackSourceOrder | null;
  order_mode: "ordered" | "shuffle";
  current_episode_id?: number | null;
  current_episode: PodcastCurrentListItem;
  upcoming: PodcastCurrentListItem[];
  items?: PodcastCurrentListItem[];
  is_complete: boolean;
}

export function toSessionPlaybackPayload(
  episodeId: number,
  context: PodcastPlaybackContext,
) {
  const sourceOrder = normalizePlaybackSourceOrder(context);
  if (context.mode === "playlist") {
    return {
      playback_mode: "playlist",
      playlist_id: context.playlistId,
      source_type: "playlist",
      source_id: context.playlistId,
      source_name: context.sourceName ?? context.playlistName ?? null,
      order_mode: context.orderMode ?? "ordered",
      ...(sourceOrder ? { source_order: sourceOrder } : {}),
    };
  }
  if (context.mode === "channel") {
    return {
      playback_mode: "channel",
      playlist_id: null,
      source_type: "channel",
      source_id: String(context.feedId),
      source_name: context.sourceName ?? context.feedTitle ?? null,
      order_mode: context.orderMode ?? "ordered",
      ...(sourceOrder ? { source_order: sourceOrder } : {}),
    };
  }
  return {
    playback_mode: "single",
    playlist_id: null,
    source_type: "single",
    source_id: String(episodeId),
    source_name: context.sourceName ?? null,
    order_mode: "ordered",
  };
}

function normalizePlaybackSourceOrder(context: PodcastPlaybackContext) {
  if (context.mode !== "playlist" && context.mode !== "channel") {
    return undefined;
  }
  const sourceOrder = context.sourceOrder;
  if (!sourceOrder) return undefined;

  const payload: PodcastPlaybackSourceOrder = {};
  if (sourceOrder.progress_filter && sourceOrder.progress_filter !== "all") {
    payload.progress_filter = sourceOrder.progress_filter;
  }
  const query = sourceOrder.query?.trim();
  if (query) {
    payload.query = query;
  }
  return Object.keys(payload).length > 0 ? payload : undefined;
}

export type ListeningSnapshotReason =
  "heartbeat" | "pause" | "hidden" | "pagehide" | "end" | "manual";

export type PodcastSessionIdentity = number | `local:${string}`;
export interface ListeningSessionStartV2Response {
  session_id: PodcastSessionIdentity;
  session_token: string | null;
  tracking_version: number;
  started_at: string;
}

export interface ListeningSnapshotIngestV2Request {
  session_id: PodcastSessionIdentity;
  session_token?: string | null;
  seq: number;
  client_ts_ms: number;
  position_seconds: number;
  duration_seconds?: number;
  playback_rate: number;
  is_playing: boolean;
  is_interacting?: boolean;
  reason: ListeningSnapshotReason;
  is_finished?: boolean;
}

export type ListeningSnapshotIngestV2Response = {
  accepted: boolean;
  last_seq: number;
} & (
  | {
      persistence: "local";
      applied_delta_seconds?: never;
      server_total_active_seconds?: never;
    }
  | {
      persistence?: "server";
      applied_delta_seconds: number;
      server_total_active_seconds: number;
    }
);

export interface LocalPodcastSessionOwner {
  start(
    episodeId: number,
    mode: ListeningMode,
    context: PodcastPlaybackContext,
    timezone: string,
    activityOwner?: "client" | "native",
  ): Promise<ListeningSessionStartV2Response>;
  ingest(
    payload: ListeningSnapshotIngestV2Request,
  ): Promise<ListeningSnapshotIngestV2Response>;
}
let localPodcastSessions: LocalPodcastSessionOwner | undefined;
export function bindLocalPodcastSessions(owner: LocalPodcastSessionOwner) {
  localPodcastSessions = owner;
  return () => {
    if (localPodcastSessions === owner) localPodcastSessions = undefined;
  };
}

export interface PodcastPositionState {
  exists: boolean;
  position_seconds: number;
  duration_seconds: number;
  is_finished: boolean;
  last_synced_at?: string | null;
  server_timestamp: number;
  progress_version: number | null;
  progress_percent?: number | null;
}

export type PodcastPositionSyncOutcome =
  "applied" | "equivalent" | "conflict" | "ignored";

export interface PositionSyncResponse {
  success: boolean;
  outcome: PodcastPositionSyncOutcome;
  applied: boolean;
  equivalent: boolean;
  conflict: boolean;
  state: PodcastPositionState;
  message?: string | null;
  progress_percent?: number | null;
}

export interface PodcastCompletionSyncPayload {
  position_seconds: number;
  duration_seconds: number;
  timestamp: number;
  device_id: string;
  device_type?: string | null;
  playback_rate?: number;
}

export type PodcastProgressRepairExpectedState =
  | {
      exists: true;
      progress_version: number;
      position_seconds: number;
      is_finished: boolean;
    }
  | {
      exists: false;
    };

export interface PodcastProgressRepairPayload {
  position_seconds: number;
  duration_seconds: number;
  device_id: string;
  device_type?: string | null;
  playback_rate?: number;
  expected: PodcastProgressRepairExpectedState;
}

export interface NativeListeningCatchupPayload {
  idempotency_key: string;
  from_position_seconds: number;
  to_position_seconds: number;
  occurred_at: number;
  playback_rate?: number;
  listening_mode?: ListeningMode;
  timezone?: string;
}

export interface NativeListeningCatchupResponse {
  accepted: boolean;
  applied_delta_seconds: number;
  equivalent: boolean;
}

const PODCAST_EPISODE_BATCH_LIMIT = 200;

interface EpisodeBatchItem {
  episode: PodcastEpisode;
  feed: {
    id: number;
    title: string;
    image_url?: string | null;
  };
}

/** Domain ingestion seam. The platform binds this once; beginning before the
 * request captures the account generation, so late responses cannot cross it. */
export type PodcastRecordInput = {
  episode: Partial<PodcastEpisode> & Pick<PodcastEpisode, "id" | "title">;
  feed: EpisodeBatchItem["feed"];
};
let beginRecordIngestion:
  (() => (items: PodcastRecordInput[]) => Promise<void>) | undefined;
export function bindPodcastRecordIngestion(
  begin: () => (items: PodcastRecordInput[]) => Promise<void>,
) {
  beginRecordIngestion = begin;
  return () => {
    if (beginRecordIngestion === begin) beginRecordIngestion = undefined;
  };
}
function recordIngestion() {
  const ingest = beginRecordIngestion?.();
  return async (items: PodcastRecordInput[]) => {
    await ingest?.(items).catch(() => undefined);
  };
}

function withPodcastFeedTitle(
  episode: PodcastEpisode,
  feed?: { title?: string | null } | null,
): PodcastEpisode {
  const feedTitle = feed?.title?.trim();
  return feedTitle ? { ...episode, feed_title: feedTitle } : episode;
}

function withCurrentListFeedTitle(
  item: PodcastCurrentListItem,
): PodcastCurrentListItem {
  return {
    ...item,
    episode: withPodcastFeedTitle(item.episode, item.feed),
  };
}

function parseApiErrorMessage(text: string, fallback: string) {
  if (!text) return fallback;
  try {
    const payload = JSON.parse(text) as { detail?: unknown; message?: unknown };
    const detail = payload.detail ?? payload.message;
    return (typeof detail === "string" && detail.trim()) || fallback;
  } catch {
    return text;
  }
}

function syncObservedPosition(
  episodeId: number,
  position: Omit<
    components["schemas"]["PositionSyncRequest"],
    "is_finished"
  > & { is_finished?: boolean },
  options?: RequestInit & Pick<ApiRequestInit, "mutationNotification">,
) {
  return apiPost(
    `/api/podcast/episode/${episodeId}/position/sync`,
    position,
    options,
  );
}

// A stalled gateway must release the single-flight queue and native journal
// so their existing retry paths can run. Bound JSON decoding as well as fetch.
const PLAYBACK_SYNC_TIMEOUT_MS = 15_000;
function readPlaybackState<T>(path: string) {
  return runWithRequestDeadline(
    (signal) => apiGet<T>(path, { signal }),
    PLAYBACK_SYNC_TIMEOUT_MS,
  );
}
function syncNativeFact<T>(
  path: string,
  body: object,
  options?: Pick<RequestInit, "signal">,
) {
  // A replay owner supplying its own signal already owns cancellation.
  if (options?.signal) return apiPost<T>(path, body, options);
  return runWithRequestDeadline(
    (signal) => apiPost<T>(path, body, { signal }),
    PLAYBACK_SYNC_TIMEOUT_MS,
  );
}

export const podcastApi = {
  streamRecentFollowUp(
    episodeId: number,
    request: PodcastRecentQuestionRequest,
    signal?: AbortSignal,
  ) {
    return authFetch(`/api/podcast/episode/${episodeId}/recent-follow-up`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      body: JSON.stringify(request),
      signal,
    });
  },
  transcribeRecent(
    episodeId: number,
    request: PodcastRecentTranscriptionRequest,
    options: {
      captureId: string;
      signal?: AbortSignal;
      isCurrent?: () => boolean;
    },
  ) {
    return apiPost<PodcastRecentTranscriptionResponse>(
      `/api/podcast/episode/${episodeId}/transcribe-recent`,
      request,
      {
        headers: { "Idempotency-Key": options.captureId },
        signal: options.signal,
        isCurrent: options.isCurrent,
        mutationNotification: "none",
      },
    );
  },
  alignTranscript(
    episodeId: number,
    request: PodcastAlignmentRequest,
    options?: { signal?: AbortSignal; isCurrent?: () => boolean },
  ) {
    return apiPost<PodcastAlignmentResponse>(
      `/api/podcast/episode/${episodeId}/align-transcript`,
      request,
      options,
    );
  },
  async search(query: string, limit = 20, category?: string | null) {
    const params = new URLSearchParams({
      q: query,
      limit: String(limit),
    });
    if (category) {
      params.set("category", category);
    }
    return apiGet(`/api/podcast/search?${params.toString()}`) as Promise<
      PodcastDiscoveryEntry[]
    >;
  },

  async getTrending(limit = 20, category?: string | null) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (category) {
      params.set("category", category);
    }
    return apiGet(`/api/podcast/trending?${params.toString()}`) as Promise<
      PodcastDiscoveryEntry[]
    >;
  },

  async getCategories() {
    return apiGet("/api/podcast/categories") as Promise<PodcastCategory[]>;
  },

  async getSubscriptions() {
    return apiGet("/api/podcast/feeds") as Promise<PodcastFeed[]>;
  },

  async getFeed(
    feedId: number,
    limit = 50,
    offset = 0,
    query = "",
    progressFilter: PodcastEpisodeProgressFilter = "all",
    options?: RequestInit,
  ) {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    const normalizedQuery = query.trim();
    if (normalizedQuery) {
      params.set("q", normalizedQuery);
    }
    if (progressFilter !== "all") {
      params.set("progress_filter", progressFilter);
    }
    const detail = (await apiGet(
      `/api/podcast/feed/${feedId}?${params.toString()}`,
      options,
    )) as FeedDetailResponse;
    return {
      ...detail,
      episodes: detail.episodes.map((episode) =>
        withPodcastFeedTitle(episode, detail.feed),
      ),
    };
  },

  async getEpisode(episodeId: number, options?: RequestInit) {
    const ingest = recordIngestion();
    const data = await apiPost(
      "/api/podcast/episodes/batch",
      {
        episode_ids: [episodeId],
      },
      options,
    );
    if (!data || data.length === 0) {
      throw new Error(`Episode ${episodeId} not found`);
    }
    // Backend returns nested {episode: {...}, feed: {...}}
    const item = data[0] as EpisodeBatchItem;
    await ingest([item]);
    return {
      ...withPodcastFeedTitle(item.episode, item.feed),
      image_url: item.episode.image_url || item.feed?.image_url || undefined,
    } as PodcastEpisode;
  },

  async getEpisodesBatch(episodeIds: number[], options?: RequestInit) {
    const isCurrent = authService.captureRuntimeGuard();
    const assertCurrent = () => {
      throwIfRequestAborted(options?.signal);
      if (!isCurrent()) throw new AuthRuntimeChangedError();
    };
    const ingest = recordIngestion();
    const ids = [...new Set(episodeIds)];
    const items: EpisodeBatchItem[] = [];
    // Keep each request bounded without truncating downloaded/saved collections.
    // Publish only a complete read: a failed chunk is not an authoritative subset.
    for (
      let offset = 0;
      offset < ids.length;
      offset += PODCAST_EPISODE_BATCH_LIMIT
    ) {
      assertCurrent();
      const chunk = (await apiPost(
        "/api/podcast/episodes/batch",
        {
          episode_ids: ids.slice(offset, offset + PODCAST_EPISODE_BATCH_LIMIT),
        },
        options,
      )) as EpisodeBatchItem[];
      assertCurrent();
      items.push(...chunk);
    }
    assertCurrent();
    await ingest(items);
    assertCurrent();
    return items.map((item) => ({
      ...item,
      episode: withPodcastFeedTitle(item.episode, item.feed),
    }));
  },

  async preview(rssUrl: string) {
    return apiPost("/api/podcast/preview", {
      rss_url: rssUrl,
    }) as Promise<FeedDetailResponse>;
  },

  async subscribe(rssUrl: string, title?: string) {
    return apiPost("/api/podcast/subscribe", {
      rss_url: rssUrl,
      ...(title ? { title: title.slice(0, 300) } : {}),
    } satisfies components["schemas"]["SubscribeRequest"]) as Promise<PodcastFeed>;
  },

  async retryEpisodeImport(feedId: number, options?: RequestInit) {
    return apiPost(
      `/api/podcast/feed/${feedId}/episode-import/retry`,
      undefined,
      options,
    ) as Promise<PodcastFeed>;
  },

  async unsubscribe(feedId: number) {
    return apiDelete(`/api/podcast/feed/${feedId}`);
  },

  async refreshFeed(feedId: number, options?: RequestInit) {
    return apiPost(`/api/podcast/feed/${feedId}/refresh`, {}, options);
  },

  async importOPMLFromFile(
    fileUri: string,
    fileName: string = "podcasts.opml",
    fetchImplementation?: FetchImplementation,
  ) {
    const formData = new FormData();
    formData.append("file", {
      uri: fileUri,
      name: fileName,
      type: "text/xml",
    } as any);

    const response = await authFetch(
      "/api/podcast/opml/import",
      {
        method: "POST",
        headers: { Accept: "application/json" },
        body: formData,
      },
      fetchImplementation,
    );

    if (!response.ok) {
      const text = await response.text();
      throw new Error(text || "Failed to import OPML");
    }

    return response.json();
  },

  async exportOPMLText() {
    const response = await authFetch("/api/podcast/opml/export", {
      method: "GET",
      headers: {
        Accept: "application/xml,text/xml,*/*",
      },
    });

    if (!response.ok) {
      const text = await response.text();
      throw new Error(text || "Failed to export OPML");
    }

    return response.text();
  },

  async getRecentlyPlayed() {
    const ingest = recordIngestion();
    const items = (await apiGet(
      "/api/podcast/recently-played",
    )) as PodcastRecentlyPlayedItem[];
    await ingest(items);
    return items;
  },

  async getFavoriteEpisodeIds() {
    if (localPodcastLists) return localPodcastLists.favoriteIds();
    const result = await apiGet("/api/podcast/favorites/ids");
    if (Array.isArray(result)) {
      return result as number[];
    }
    if (
      result &&
      typeof result === "object" &&
      Array.isArray((result as { episode_ids?: unknown }).episode_ids)
    ) {
      return (result as { episode_ids: number[] }).episode_ids;
    }
    return [];
  },

  async getFavorites(limit = 100, offset = 0) {
    if (localPodcastLists) return localPodcastLists.favorites(limit, offset);
    return apiGet(
      `/api/podcast/favorites?limit=${limit}&offset=${offset}`,
    ) as Promise<PodcastFavoriteItem[]>;
  },

  async addFavoriteEpisode(episodeId: number, record?: PodcastRecordInput) {
    if (localPodcastLists)
      return localPodcastLists.edit(
        {
          kind: "favorite",
          action: "set",
          episode_id: episodeId,
          favorite: true,
        },
        record,
      );
    return apiPost(`/api/podcast/episode/${episodeId}/favorite`, {});
  },

  async removeFavoriteEpisode(episodeId: number) {
    if (localPodcastLists)
      return localPodcastLists.edit({
        kind: "favorite",
        action: "set",
        episode_id: episodeId,
        favorite: false,
      });
    return apiDelete(`/api/podcast/episode/${episodeId}/favorite`);
  },

  async getPlaylists(options?: PodcastListReadOptions) {
    if (localPodcastLists) return localPodcastLists.playlists(options);
    return apiGet("/api/podcast/playlists") as Promise<PodcastPlaylist[]>;
  },

  async getPlaylist(playlistId: string) {
    if (localPodcastLists) return localPodcastLists.playlist(playlistId);
    return apiGet(
      `/api/podcast/playlists/${encodeURIComponent(playlistId)}`,
    ) as Promise<PodcastPlaylist>;
  },

  async createPlaylist(name: string) {
    if (localPodcastLists) return localPodcastLists.create(name);
    return apiPost("/api/podcast/playlists", {
      name,
    }) as Promise<PodcastPlaylist>;
  },

  async renamePlaylist(playlistId: string, name: string) {
    if (localPodcastLists)
      return (await localPodcastLists.edit({
        kind: "playlist",
        action: "rename",
        playlist_id: playlistId,
        name,
      }))!;
    return apiPatch(
      `/api/podcast/playlists/${encodeURIComponent(playlistId)}`,
      {
        name,
      },
    ) as Promise<PodcastPlaylist>;
  },

  async deletePlaylist(playlistId: string) {
    if (localPodcastLists)
      return localPodcastLists.edit({
        kind: "playlist",
        action: "delete",
        playlist_id: playlistId,
      });
    return apiDelete(
      `/api/podcast/playlists/${encodeURIComponent(playlistId)}`,
    );
  },

  async importPlaylists(playlists: PodcastPlaylist[]) {
    return apiPost("/api/podcast/playlists/import", {
      playlists,
    }) as Promise<PodcastPlaylist[]>;
  },

  async addEpisodeToPlaylist(playlistId: string, episodeId: number) {
    if (localPodcastLists)
      return (await localPodcastLists.edit({
        kind: "playlist",
        action: "add",
        playlist_id: playlistId,
        episode_id: episodeId,
      }))!;
    return apiPost(
      `/api/podcast/playlists/${encodeURIComponent(playlistId)}/episodes/${episodeId}`,
      {},
    ) as Promise<PodcastPlaylist>;
  },

  async removeEpisodeFromPlaylist(playlistId: string, episodeId: number) {
    if (localPodcastLists)
      return (await localPodcastLists.edit({
        kind: "playlist",
        action: "remove",
        playlist_id: playlistId,
        episode_id: episodeId,
      }))!;
    return apiDelete(
      `/api/podcast/playlists/${encodeURIComponent(playlistId)}/episodes/${episodeId}`,
    ) as Promise<PodcastPlaylist>;
  },

  async moveEpisodeInPlaylist(
    playlistId: string,
    episodeId: number,
    direction: "up" | "down",
  ) {
    if (localPodcastLists)
      return (await localPodcastLists.edit({
        kind: "playlist",
        action: "move",
        playlist_id: playlistId,
        episode_id: episodeId,
        direction,
      }))!;
    return apiPost(
      `/api/podcast/playlists/${encodeURIComponent(playlistId)}/episodes/${episodeId}/move`,
      { direction },
    ) as Promise<PodcastPlaylist>;
  },

  async startTranscriptionJob(
    episodeId: number,
    options: Partial<components["schemas"]["StartTranscriptionRequest"]> = {},
  ) {
    return apiPost(`/api/podcast/episode/${episodeId}/transcription-job`, {
      force: options.force ?? false,
      executor: options.executor ?? "server",
    }) as Promise<PodcastTranscriptionJobResponse>;
  },

  async getCurrentTranscriptionJob(episodeId: number) {
    return apiGet(
      `/api/podcast/transcription-jobs/current?episode_id=${episodeId}`,
    ) as Promise<PodcastTranscriptionJobState | null>;
  },

  async getTranscriptionJob(jobId: string) {
    return apiGet(
      `/api/podcast/transcription-jobs/${encodeURIComponent(jobId)}`,
    ) as Promise<PodcastTranscriptionJobState>;
  },

  async getTranscriptionJobsBatch(episodeIds: number[]) {
    return apiPost("/api/podcast/transcription-jobs/batch", {
      episode_ids: episodeIds,
    }) as Promise<PodcastTranscriptionJobsBatchResponse>;
  },

  async startMobileTranscriptionJob(
    episodeId: number,
    options: StartMobileTranscriptionJobOptions,
    fetchImplementation: FetchImplementation,
  ) {
    const formData = new FormData();
    // This part is a React Native file reference, not an in-memory Blob.
    formData.append("file", {
      uri: options.fileUri,
      name: options.fileName || `${episodeId}.mp3`,
      type: "audio/mpeg",
    } as unknown as Blob);
    formData.append("force", String(options.force ?? false));
    if (options.sourceHash) {
      formData.append("source_hash", options.sourceHash);
    }

    const response = await authFetch(
      `/api/podcast/episode/${episodeId}/mobile-transcription-job`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
        },
        body: formData,
      },
      fetchImplementation,
    );

    if (!response.ok) {
      // Legacy upload errors can contain only `detail` or plain text.
      const fallback = parseApiErrorMessage(
        await response.clone().text(),
        "Failed to start mobile transcription",
      );
      throw await apiErrorFromResponse(response, fallback);
    }

    return response.json() as Promise<PodcastTranscriptionJobResponse>;
  },

  async getPlayerContent(episodeId: number, options?: RequestInit) {
    return apiGet(
      `/api/content/player/podcast/${episodeId}`,
      options,
    ) as Promise<PodcastPlayerBundle>;
  },

  async getPlaybackTokens(episodeIds: number[]) {
    return apiPost("/api/podcast/episodes/playback-tokens", {
      episode_ids: episodeIds,
    }) as Promise<PodcastPlaybackTokenBatchResponse>;
  },

  syncObservedPosition,

  async syncPosition(
    episodeId: number,
    position: number,
    deviceId: string,
    deviceType: string = "mobile",
  ) {
    return syncObservedPosition(episodeId, {
      position_seconds: position,
      timestamp: Date.now(),
      device_id: deviceId,
      device_type: deviceType,
      playback_rate: 1,
    });
  },

  async getPositionPreflight(episodeId: number) {
    return readPlaybackState<PodcastPositionState>(
      `/api/podcast/episode/${episodeId}/position`,
    );
  },

  async syncCompletionPosition(
    episodeId: number,
    payload: PodcastCompletionSyncPayload,
    options?: Pick<RequestInit, "signal">,
  ) {
    return syncNativeFact<PositionSyncResponse>(
      `/api/podcast/episode/${episodeId}/position/completion-sync`,
      {
        sync_kind: "completion",
        is_finished: true,
        position_seconds: payload.position_seconds,
        duration_seconds: payload.duration_seconds,
        timestamp: payload.timestamp,
        device_id: payload.device_id,
        device_type: payload.device_type ?? "mobile",
        playback_rate: payload.playback_rate ?? 1,
      },
      options,
    );
  },

  async repairPositionConditional(
    episodeId: number,
    payload: PodcastProgressRepairPayload,
  ) {
    return syncNativeFact<PositionSyncResponse>(
      `/api/podcast/episode/${episodeId}/position/progress-repair`,
      {
        sync_kind: "progress_repair",
        position_seconds: payload.position_seconds,
        duration_seconds: payload.duration_seconds,
        device_id: payload.device_id,
        device_type: payload.device_type ?? "mobile",
        playback_rate: payload.playback_rate ?? 1,
        progress_update_policy: "repair_if_unchanged",
        expected: payload.expected,
      },
    );
  },

  async recordNativeListeningCatchup(
    episodeId: number,
    payload: NativeListeningCatchupPayload,
  ) {
    return syncNativeFact<NativeListeningCatchupResponse>(
      `/api/podcast/episode/${episodeId}/listening/native-catchup`,
      {
        sync_kind: "native_listening_catchup",
        idempotency_key: payload.idempotency_key,
        from_position_seconds: payload.from_position_seconds,
        to_position_seconds: payload.to_position_seconds,
        occurred_at: payload.occurred_at,
        playback_rate: payload.playback_rate ?? 1,
        listening_mode: payload.listening_mode ?? "normal",
        timezone: payload.timezone ?? resolveClientTimezone(),
      },
    );
  },

  // Session Management
  session: {
    async startV2(
      episodeId: number,
      listeningMode: ListeningMode = "normal",
      playbackContext: PodcastPlaybackContext = { mode: "single" },
      timezone = resolveClientTimezone(),
      activityOwner: "client" | "native" = "client",
    ) {
      if (localPodcastSessions)
        return localPodcastSessions.start(
          episodeId,
          listeningMode,
          playbackContext,
          timezone,
          activityOwner,
        );
      const contextPayload = toSessionPlaybackPayload(
        episodeId,
        playbackContext,
      );
      return apiPost("/api/podcast/session/start-v2", {
        episode_id: episodeId,
        listening_mode: listeningMode,
        timezone,
        ...contextPayload,
      }) as Promise<ListeningSessionStartV2Response>;
    },

    async getCurrentList(limit = 20) {
      const list = await readPlaybackState<PodcastCurrentListResponse>(
        `/api/podcast/current-list?limit=${limit}`,
      );
      return {
        ...list,
        current_episode: withCurrentListFeedTitle(list.current_episode),
        upcoming: list.upcoming.map(withCurrentListFeedTitle),
        ...(list.items
          ? { items: list.items.map(withCurrentListFeedTitle) }
          : {}),
      };
    },

    async getCurrentListNext(finishedEpisodeId?: number) {
      const suffix = finishedEpisodeId
        ? `?finished_episode_id=${finishedEpisodeId}`
        : "";
      const item = await readPlaybackState<PodcastCurrentListItem | null>(
        `/api/podcast/current-list/next${suffix}`,
      );
      return item ? withCurrentListFeedTitle(item) : null;
    },

    async ingestV2(payload: ListeningSnapshotIngestV2Request) {
      if (typeof payload.session_id === "string") {
        if (!localPodcastSessions) throw new Error("Local session unavailable");
        return localPodcastSessions.ingest(payload);
      }
      return apiPost(
        "/api/podcast/session/ingest-v2",
        payload,
      ) as Promise<ListeningSnapshotIngestV2Response>;
    },

    async endV2(payload: ListeningSnapshotIngestV2Request) {
      if (typeof payload.session_id === "string") {
        if (!localPodcastSessions) throw new Error("Local session unavailable");
        return localPodcastSessions.ingest({ ...payload, reason: "end" });
      }
      return apiPost(
        "/api/podcast/session/end-v2",
        payload,
      ) as Promise<ListeningSnapshotIngestV2Response>;
    },
  },
};
