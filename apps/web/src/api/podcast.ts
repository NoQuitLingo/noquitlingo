/**
 * Podcast API client.
 */

import {
  resolveClientTimezone,
  podcastApi as sharedPodcastApi,
  type PodcastSessionIdentity,
  type ListeningSnapshotIngestV2Response as SharedListeningSnapshotResponse,
  authService,
  AuthRuntimeChangedError,
  publishApiMutation,
  type FeedDetailResponse,
  type PodcastCategory,
  type PodcastDiscoveryEntry,
  type PodcastFeed,
  type ApiRequestInit,
} from "@noquitlingo/api";
import { podcastActivity } from "@noquitlingo/shared/current-activity";
import {
  expirePodcastPositionPreviews,
  getLocalDataRuntime,
  refreshPodcastRecentlyPlayedAfterCompletion,
  unsubscribePodcastFeed,
} from "@noquitlingo/shared/local-data";
import { includeDeviceLocalAudiobooks } from "../utils/desktopCapabilities";
import { authFetch, apiDelete, apiGet, apiPost } from "./auth";
import { readPodcastPreview } from "../lib/podcastPreviewRead";
import {
  loadPodcastDiscovery,
  podcastCategorySnapshot,
  podcastTrendingSnapshot,
} from "../lib/podcastDiscoverySnapshots";

const BASE_URL = "/api/podcast";
const inFlightReadRequests = new Map<
  string,
  { promise: Promise<unknown>; isCurrent: () => boolean }
>();

interface SearchPodcastsOptions {
  limit?: number;
  country?: string;
  category?: string | null;
}

interface ImportOPMLProgress {
  type?: string;
  current?: number;
  total?: number;
  title?: string;
  success?: boolean;
  error?: string;
  imported?: number;
  skipped?: number;
  failed?: number;
}

interface ImportOPMLResult {
  imported: number;
  skipped: number;
  failed: number;
  total: number;
}

interface PositionSyncData {
  position: number;
  isFinished?: boolean;
  duration?: number;
  timestamp?: string | number;
  deviceId?: string;
  deviceType?: string;
  playbackRate?: number;
}

export interface ListeningSessionStartV2Response {
  session_id: PodcastSessionIdentity;
  session_token: string | null;
  tracking_version: number;
  started_at: string;
}

export type ListeningSnapshotReason =
  "heartbeat" | "pause" | "hidden" | "pagehide" | "end" | "manual";

export type PodcastEpisodeProgressFilter = "all" | "unfinished" | "finished";

export interface PodcastPlaybackSourceOrder {
  progress_filter?: PodcastEpisodeProgressFilter;
  query?: string;
}

function isPodcastEpisodeProgressFilter(
  value: unknown,
): value is PodcastEpisodeProgressFilter {
  return value === "all" || value === "unfinished" || value === "finished";
}

export interface ListeningSnapshotIngestV2Request {
  session_id: PodcastSessionIdentity;
  session_token?: string | null;
  seq: number;
  client_ts_ms: number;
  position_seconds: number;
  playback_rate: number;
  is_playing: boolean;
  is_interacting?: boolean;
  reason: ListeningSnapshotReason;
  is_finished?: boolean;
}

export interface PodcastPlaylistItemResponse {
  episode_id: number;
  added_at: string;
}

export interface PodcastPlaylistResponse {
  id: string;
  name: string;
  is_default?: boolean;
  created_at: string;
  updated_at: string;
  items: PodcastPlaylistItemResponse[];
}

interface PodcastPlaybackContextMetadata {
  entryPoint?: string;
  orderMode?: "ordered" | "shuffle";
}

export type PodcastPlaybackContext = PodcastPlaybackContextMetadata &
  (
    | { mode: "single"; sourceName?: string }
    | {
        mode: "channel";
        feedId: number;
        feedTitle?: string;
        sourceName?: string;
        sourceOrder?: PodcastPlaybackSourceOrder;
      }
    | {
        mode: "playlist";
        playlistId: string;
        playlistName?: string;
        sourceName?: string;
        sourceOrder?: PodcastPlaybackSourceOrder;
      }
  );

export interface PodcastCurrentListItem {
  episode: {
    id: number;
    title: string;
    audio_url: string;
    image_url?: string | null;
    artwork?: {
      thumbnail_url?: string | null;
      image_url?: string | null;
      version?: string | null;
    } | null;
    duration_seconds?: number;
    position_seconds?: number;
    is_finished?: boolean;
  };
  feed: {
    id: number;
    title: string;
    image_url?: string | null;
    artwork?: {
      thumbnail_url?: string | null;
      image_url?: string | null;
      version?: string | null;
    } | null;
  };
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

export interface PodcastTranscriptionJob {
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
  jobs: Record<number, PodcastTranscriptionJob>;
  transcripts: Record<number, { revision: string; available: boolean }>;
}

export interface StartPodcastTranscriptionJobResponse {
  status: string;
  message: string;
  job_id?: string | null;
}

function normalizePodcastPlaybackSourceOrder(
  sourceOrder?: PodcastPlaybackSourceOrder,
): PodcastPlaybackSourceOrder | undefined {
  if (!sourceOrder) return undefined;

  const normalized: PodcastPlaybackSourceOrder = {};
  const progressFilter = sourceOrder.progress_filter;
  if (
    isPodcastEpisodeProgressFilter(progressFilter) &&
    progressFilter !== "all"
  ) {
    normalized.progress_filter = progressFilter;
  }

  const query =
    typeof sourceOrder.query === "string" ? sourceOrder.query.trim() : "";
  if (query) {
    normalized.query = query;
  }

  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

export type ListeningSnapshotIngestV2Response = SharedListeningSnapshotResponse;

const createPodcastApiError = (code: string, status?: number): Error =>
  Object.assign(new Error(code), {
    code,
    ...(status === undefined ? {} : { status }),
  });

function dedupeInFlightRead<T>(
  key: string,
  loader: () => Promise<T>,
): Promise<T> {
  const scopedKey = JSON.stringify([
    authService.getBaseUrl(),
    authService.getSessionScope(),
    key,
  ]);
  const existing = inFlightReadRequests.get(scopedKey);
  if (existing?.isCurrent()) return existing.promise as Promise<T>;

  const isCurrent = authService.captureRuntimeGuard();
  const promise = loader()
    .then((value) => {
      if (!isCurrent()) throw new AuthRuntimeChangedError();
      return value;
    })
    .finally(() => {
      if (inFlightReadRequests.get(scopedKey)?.promise === promise)
        inFlightReadRequests.delete(scopedKey);
    });
  inFlightReadRequests.set(scopedKey, { promise, isCurrent });
  return promise;
}

export async function searchPodcasts(
  query: string,
  { limit = 20, country = "US", category = null }: SearchPodcastsOptions = {},
): Promise<PodcastDiscoveryEntry[]> {
  const params = new URLSearchParams({
    q: query,
    limit: String(limit),
    country,
  });
  if (category) params.append("category", category);
  return apiGet(`${BASE_URL}/search?${params}`);
}

export async function getTrendingPodcasts({
  limit = 100,
  country = "US",
  category = null,
}: SearchPodcastsOptions = {}): Promise<PodcastDiscoveryEntry[]> {
  const params = new URLSearchParams({ limit: String(limit), country });
  if (category) params.append("category", category);
  return readPodcastPreview<PodcastDiscoveryEntry[]>(
    ["trending", limit, country, category],
    "podcast-catalog",
    (signal) =>
      loadPodcastDiscovery(
        `${BASE_URL}/trending?${params}`,
        signal,
        podcastTrendingSnapshot(category, limit, country),
      ),
    5 * 60_000,
  );
}

export async function getCategories(): Promise<PodcastCategory[]> {
  return readPodcastPreview<PodcastCategory[]>(
    ["categories"],
    "podcast-catalog",
    (signal) =>
      loadPodcastDiscovery(
        `${BASE_URL}/categories`,
        signal,
        podcastCategorySnapshot,
      ),
    60 * 60_000,
  );
}

export async function previewPodcast(
  rssUrl: string,
): Promise<FeedDetailResponse> {
  return apiPost(`${BASE_URL}/preview`, { rss_url: rssUrl });
}

export async function subscribeToPodcast(
  rssUrl: string,
  target?: { id?: number | string; title?: string },
): Promise<PodcastFeed> {
  const isCurrent = authService.captureRuntimeGuard();
  const result = (await apiPost(`${BASE_URL}/subscribe`, {
    rss_url: rssUrl,
    ...(target?.title ? { title: target.title.slice(0, 300) } : {}),
  })) as PodcastFeed;
  if (!isCurrent()) throw new AuthRuntimeChangedError();
  podcastActivity.feedSubscribed({
    sourceId: "web:podcast-subscriptions",
    resource: {
      type: "podcast_feed",
      id:
        result?.id === undefined
          ? target?.id === undefined
            ? undefined
            : String(target.id)
          : String(result.id),
      title: result?.title || target?.title,
    },
  });
  return result;
}

export async function unsubscribeFromPodcast(feedId: number, title?: string) {
  const isCurrent = authService.captureLocalAdmissionGuard();
  const result = await unsubscribePodcastFeed(
    feedId,
    (id) => apiDelete(`${BASE_URL}/feed/${id}`),
    authFetch,
  );
  if (!isCurrent()) return result;
  podcastActivity.feedUnsubscribed({
    sourceId: "web:podcast-subscriptions",
    resource: {
      type: "podcast_feed",
      id: String(feedId),
      title,
    },
  });
  return result;
}

export async function getSubscriptions() {
  const url = `${BASE_URL}/feeds`;
  return dedupeInFlightRead(`GET:${url}`, () => apiGet(url));
}

export async function getFeedDetail(
  feedId: number,
  limit = 50,
  offset = 0,
  query = "",
  progressFilter: "all" | "unfinished" | "finished" = "all",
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
  return apiGet(`${BASE_URL}/feed/${feedId}?${params.toString()}`);
}

export async function refreshFeed(feedId: number, options?: RequestInit) {
  return apiPost(`${BASE_URL}/feed/${feedId}/refresh`, undefined, options);
}

export async function importOPML(file: File) {
  const formData = new FormData();
  formData.append("file", file);

  const response = await authFetch(`${BASE_URL}/opml/import`, {
    method: "POST",
    body: formData,
  });
  if (!response.ok) {
    throw createPodcastApiError("podcast_import_failed", response.status);
  }
  const result = (await response.json()) as ImportOPMLResult;
  podcastActivity.subscriptionsImported({
    sourceId: "web:podcast-opml",
    resource: {
      type: "podcast_subscription_collection",
      id: "subscriptions",
    },
    ...result,
  });
  return result;
}

export async function importOPMLStreaming(
  file: File,
  onProgress?: (progress: ImportOPMLProgress) => void,
): Promise<ImportOPMLResult> {
  const mutationScope = authService.getSessionScope();
  let completionPublished = false;
  const formData = new FormData();
  formData.append("file", file);

  const response = await authFetch(`${BASE_URL}/opml/import/stream`, {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    throw createPodcastApiError("podcast_import_failed", response.status);
  }

  if (!response.body) {
    throw createPodcastApiError("podcast_import_stream_unavailable");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let result: ImportOPMLResult = {
    imported: 0,
    skipped: 0,
    failed: 0,
    total: 0,
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    if (!value) continue;

    buffer += decoder.decode(value, { stream: true });

    const lines = buffer.split("\n\n");
    buffer = lines.pop() || "";

    for (const line of lines) {
      if (!line.startsWith("data: ")) {
        continue;
      }

      try {
        const data = JSON.parse(line.slice(6)) as ImportOPMLProgress;
        onProgress?.(data);

        if (data.type === "complete") {
          result = {
            imported: typeof data.imported === "number" ? data.imported : 0,
            skipped: typeof data.skipped === "number" ? data.skipped : 0,
            failed: typeof data.failed === "number" ? data.failed : 0,
            total: typeof data.total === "number" ? data.total : 0,
          };
          if (!completionPublished) {
            completionPublished = true;
            publishApiMutation(
              mutationScope,
              "POST",
              `${BASE_URL}/opml/import/stream`,
            );
          }
        }
      } catch {
        throw createPodcastApiError("podcast_import_stream_invalid");
      }
    }
  }

  if (!completionPublished) {
    throw createPodcastApiError("podcast_import_stream_invalid");
  }
  podcastActivity.subscriptionsImported({
    sourceId: "web:podcast-opml",
    resource: {
      type: "podcast_subscription_collection",
      id: "subscriptions",
    },
    ...result,
  });
  return result;
}

export async function exportOPML() {
  const response = await authFetch(`${BASE_URL}/opml/export`);
  if (!response.ok) {
    throw createPodcastApiError("podcast_export_failed", response.status);
  }
  return response.blob();
}

export async function startListeningSessionV2(
  episodeId: number,
  listeningMode: "normal" | "intensive" = "normal",
  playbackContext: PodcastPlaybackContext = { mode: "single" },
  timezone = resolveClientTimezone(),
): Promise<ListeningSessionStartV2Response> {
  const context =
    playbackContext.mode === "single"
      ? playbackContext
      : {
          ...playbackContext,
          sourceOrder: normalizePodcastPlaybackSourceOrder(
            playbackContext.sourceOrder,
          ),
        };
  return sharedPodcastApi.session.startV2(
    episodeId,
    listeningMode,
    context,
    timezone,
  );
}

export async function getCurrentPodcastListNext(
  finishedEpisodeId?: number,
): Promise<PodcastCurrentListItem | null> {
  const suffix = finishedEpisodeId
    ? `?finished_episode_id=${finishedEpisodeId}`
    : "";
  return apiGet(`${BASE_URL}/current-list/next${suffix}`);
}

export async function getCurrentPodcastList(
  limit = 25,
): Promise<PodcastCurrentListResponse> {
  return apiGet(`${BASE_URL}/current-list?limit=${limit}`);
}

export async function ingestListeningSessionV2(
  payload: ListeningSnapshotIngestV2Request,
): Promise<ListeningSnapshotIngestV2Response> {
  return sharedPodcastApi.session.ingestV2(payload);
}

export async function endListeningSessionV2(
  payload: ListeningSnapshotIngestV2Request,
): Promise<ListeningSnapshotIngestV2Response> {
  return sharedPodcastApi.session.endV2(payload);
}

export async function getEpisodePosition(
  episodeId: number,
  options?: RequestInit,
) {
  return apiGet(`${BASE_URL}/episode/${episodeId}/position`, options);
}

export async function syncPosition(
  episodeId: number,
  data: PositionSyncData,
  {
    periodic = false,
    completion = false,
  }: { periodic?: boolean; completion?: boolean } = {},
) {
  const isCurrent = authService.captureRuntimeGuard();
  // An already-finished marker on a pause or cursor tick isn't a completion.
  const finishing = completion && !periodic && data.isFinished === true;
  const runtime = periodic || finishing ? getLocalDataRuntime() : undefined;
  const admission = runtime?.getAdmission();
  const previewCurrent = () =>
    !!admission &&
    admission.scope === authService.getSessionScope() &&
    runtime?.getAdmission()?.epoch === admission.epoch &&
    isCurrent();
  const request: ApiRequestInit = {
    isCurrent,
    ...(periodic && { mutationNotification: "none" }),
  };
  const result = await apiPost<{
    success: boolean;
    is_finished: boolean;
    conflict_resolved: boolean;
    position_seconds: number;
    server_timestamp: number;
  }>(
    `${BASE_URL}/episode/${episodeId}/position/sync`,
    {
      position_seconds: data.position,
      is_finished: data.isFinished || false,
      duration: data.duration,
      timestamp: data.timestamp,
      device_id: data.deviceId,
      device_type: data.deviceType,
      playback_rate: data.playbackRate,
    },
    request,
  );
  if (runtime && previewCurrent()) {
    if (periodic)
      expirePodcastPositionPreviews(runtime, includeDeviceLocalAudiobooks());
    if (
      finishing &&
      result?.success === true &&
      result.is_finished === true &&
      result.conflict_resolved === false
    )
      void refreshPodcastRecentlyPlayedAfterCompletion(
        runtime,
        authFetch,
        previewCurrent,
      ).catch(() => undefined);
  }
  return result;
}

export async function saveTranscriptionResult(payload: {
  episodeId: number;
  jobId?: string | null;
  fullText: string;
  segments: Record<string, unknown>[];
}) {
  if (payload.jobId) {
    return saveTranscriptionJobResult({
      jobId: payload.jobId,
      episodeId: payload.episodeId,
      fullText: payload.fullText,
      segments: payload.segments,
    });
  }
  return apiPost(
    `${BASE_URL}/episode/${payload.episodeId}/transcription-result`,
    {
      full_text: payload.fullText,
      segments: payload.segments,
    },
  );
}

export async function startPodcastTranscriptionJob(
  episodeId: number,
  options: {
    force?: boolean;
    executor?: "server" | "desktop_local" | "publisher_url";
  } = {},
): Promise<StartPodcastTranscriptionJobResponse> {
  return apiPost(`${BASE_URL}/episode/${episodeId}/transcription-job`, {
    force: options.force ?? false,
    executor: options.executor ?? "server",
  });
}

export async function getPodcastTranscriptionJob(
  jobId: string,
  signal?: AbortSignal,
): Promise<PodcastTranscriptionJob> {
  return apiGet(`${BASE_URL}/transcription-jobs/${encodeURIComponent(jobId)}`, {
    signal,
  });
}

export async function getCurrentPodcastTranscriptionJob(
  episodeId: number,
): Promise<PodcastTranscriptionJob | null> {
  return apiGet(
    `${BASE_URL}/transcription-jobs/current?episode_id=${episodeId}`,
  );
}

export async function getPodcastTranscriptionJobsBatch(
  episodeIds: number[],
  signal?: AbortSignal,
): Promise<PodcastTranscriptionJobsBatchResponse> {
  const url = `${BASE_URL}/transcription-jobs/batch`;
  if (signal) return apiPost(url, { episode_ids: episodeIds }, { signal });
  return dedupeInFlightRead(`POST:${url}:${episodeIds.join(",")}`, () =>
    apiPost(url, { episode_ids: episodeIds }),
  );
}

export async function saveTranscriptionJobResult(payload: {
  jobId: string;
  episodeId: number;
  fullText: string;
  segments: Record<string, unknown>[];
}) {
  return apiPost(
    `${BASE_URL}/transcription-jobs/${encodeURIComponent(payload.jobId)}/result`,
    {
      full_text: payload.fullText,
      segments: payload.segments,
    },
  );
}

export async function failPodcastTranscriptionJob(payload: {
  jobId: string;
  errorCode?: string;
  errorMessage?: string;
}) {
  const failure: { error_code?: string; error_message?: string } = {};
  if (payload.errorCode) failure.error_code = payload.errorCode;
  if (payload.errorMessage) failure.error_message = payload.errorMessage;
  return apiPost(
    `${BASE_URL}/transcription-jobs/${encodeURIComponent(payload.jobId)}/failure`,
    failure,
  );
}

export async function getRecentlyPlayed(limit = 10) {
  const url = `${BASE_URL}/recently-played?limit=${limit}`;
  return dedupeInFlightRead(`GET:${url}`, () => apiGet(url));
}

export function resetPodcastApiRequestCacheForTest() {
  inFlightReadRequests.clear();
}

export const getFavoriteEpisodeIds = () =>
  sharedPodcastApi.getFavoriteEpisodeIds();
export const getFavorites = (limit = 100, offset = 0) =>
  sharedPodcastApi.getFavorites(limit, offset);
export const addFavoriteEpisode = (episodeId: number) =>
  sharedPodcastApi.addFavoriteEpisode(episodeId);
export const removeFavoriteEpisode = (episodeId: number) =>
  sharedPodcastApi.removeFavoriteEpisode(episodeId);
export const getPodcastPlaylists = () => sharedPodcastApi.getPlaylists();
export const getPodcastPlaylist = (playlistId: string) =>
  sharedPodcastApi.getPlaylist(playlistId);
export const createPodcastPlaylist = (name: string) =>
  sharedPodcastApi.createPlaylist(name);
export const renamePodcastPlaylist = (playlistId: string, name: string) =>
  sharedPodcastApi.renamePlaylist(playlistId, name);
export const deletePodcastPlaylist = (playlistId: string) =>
  sharedPodcastApi.deletePlaylist(playlistId);

export async function importPodcastPlaylists(
  playlists: PodcastPlaylistResponse[],
) {
  return apiPost(`${BASE_URL}/playlists/import`, {
    playlists,
  }) as Promise<PodcastPlaylistResponse[]>;
}

export async function addEpisodeToPodcastPlaylist(
  playlistId: string,
  episodeId: number,
) {
  return sharedPodcastApi.addEpisodeToPlaylist(playlistId, episodeId);
}

export async function removeEpisodeFromPodcastPlaylist(
  playlistId: string,
  episodeId: number,
) {
  return sharedPodcastApi.removeEpisodeFromPlaylist(playlistId, episodeId);
}

export async function moveEpisodeInPodcastPlaylist(
  playlistId: string,
  episodeId: number,
  direction: "up" | "down",
) {
  return sharedPodcastApi.moveEpisodeInPlaylist(
    playlistId,
    episodeId,
    direction,
  );
}

export async function checkEpisodeSizes(episodeIds: number[]) {
  return apiPost(`${BASE_URL}/episodes/check-size`, {
    episode_ids: episodeIds,
  });
}

export async function downloadEpisode(episodeId: number) {
  const response = await authFetch(`${BASE_URL}/episode/${episodeId}/download`);
  if (!response.ok) {
    throw createPodcastApiError("podcast_download_failed", response.status);
  }
  return response.blob();
}

export async function getEpisodeDetail(episodeId: number) {
  return apiGet(`${BASE_URL}/episode/${episodeId}`);
}

export async function getEpisodesBatch(
  episodeIds: number[],
  options?: RequestInit,
) {
  const load = () => sharedPodcastApi.getEpisodesBatch(episodeIds, options);
  // Explicit request lifetimes must not cancel or join another caller's flight.
  if (options) return load();
  const url = `${BASE_URL}/episodes/batch`;
  return dedupeInFlightRead(`POST:${url}:${episodeIds.join(",")}`, load);
}

export async function resolvePosition(
  episodeId: number,
  data: Record<string, unknown>,
) {
  return apiPost(`${BASE_URL}/episode/${episodeId}/position/resolve`, data);
}
