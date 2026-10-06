import { apiDelete, apiGet, apiPost, apiPut, ApiError } from "../auth";
import type { components } from "../schema";
import { runWithRequestDeadline } from "../requestDeadline";

export type AudiobookTranscriptChoice =
  components["schemas"]["AudiobookTranscriptChoice"];
export type AudiobookTranscriptChoicesResponse =
  components["schemas"]["AudiobookTranscriptChoicesResponse"];
export type AudiobookTranscriptSelectionRequest =
  components["schemas"]["AudiobookTranscriptSelectionRequest"];
export type AudiobookTranscriptSelectionResponse =
  components["schemas"]["AudiobookTranscriptSelectionResponse"];

export interface AudiobookTrack {
  index: number;
  track_id?: string;
  display_order?: number;
  title: string;
  start_time?: number;
}

export interface AudiobookChapter {
  track_id: string;
  track_index: number;
  display_order: number;
  title: string;
  duration_seconds: number | null;
  start_time_seconds?: number;
  end_time_seconds?: number | null;
  file_size_bytes: number | null;
  mime_type: string | null;
  availability: "available" | "removed";
  transcript_status:
    "missing" | "preparing" | "queued" | "generating" | "ready" | "failed";
  media_revision: string | null;
}

export interface AudiobookLibraryItem {
  id: string;
  title: string;
  author?: string | null;
  publisher?: string | null;
  description?: string | null;
  language?: string | null;
  cover_image_url?: string | null;
  canonical_id?: string | null;
  has_subtitles?: boolean;
  transcript_status?: string;
  track_count?: number;
  managed?: boolean;
  subscribed?: boolean;
  provenance_label?: string | null;
  feed_id?: number | null;
  source_kind?: "operator" | "managed" | "rss";
}

export interface AudiobookLibraryResponse {
  items: AudiobookLibraryItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface AudiobookBook extends AudiobookLibraryItem {
  chapters: AudiobookChapter[];
}

export interface AudiobookFeedPreviewChapter {
  preview_id: string;
  display_order: number;
  title: string;
  duration_seconds: number | null;
  file_size_bytes: number | null;
  mime_type: string | null;
}

export interface AudiobookFeedPreview {
  preview_revision: string;
  preview_token: string;
  title: string;
  author: string | null;
  publisher: string | null;
  description: string | null;
  language: string | null;
  cover_url: string | null;
  chapter_count: number;
  unsupported_entry_count: number;
  known_duration_seconds: number | null;
  duration_complete: boolean;
  ordering_basis: "explicit_episode" | "document";
  ordering_ambiguous: boolean;
  chapters: AudiobookFeedPreviewChapter[];
  chapters_truncated: boolean;
}

export interface AudiobookSubscriptionResult {
  status: "subscribed" | "already_subscribed";
  feed_id: number;
  book: AudiobookBook;
}

export type AudiobookDownloadSource = Required<
  components["schemas"]["AudiobookDownloadSourceResponse"]
>;

export type AudiobookTrackMediaAccess = Required<
  components["schemas"]["AudiobookTrackMediaAccessResponse"]
>;

export interface AudiobookTranscriptSegment {
  start_time: number;
  end_time: number;
  text: string;
}

export type AudiobookTrackTranscript = Required<
  components["schemas"]["AudiobookTrackTranscriptResponse"]
>;

export interface AudiobookBlock {
  type: string;
  text?: string;
  sentences?: string[];
  start_time?: number;
  end_time?: number;
}

export interface AudiobookBundle {
  id: string;
  source_type: string;
  title: string;
  audio_url?: string;
  blocks: AudiobookBlock[];
  metadata?: {
    tracks?: AudiobookTrack[];
    track_count?: number;
    track_id?: string;
    track_index?: number;
    media_revision?: string;
    subtitle_revision?: string;
    transcript_status?: string;
    [key: string]: unknown;
  };
}

export interface AudiobookProgressResponse {
  book_id: string;
  content_origin?: "local" | "remote";
  track_index: number;
  track_id?: string | null;
  media_revision?: string | null;
  position_seconds: number;
  duration_seconds: number;
  is_finished: boolean;
  last_mode: string | null;
  updated_at: string | null;
}

export type AudiobookMediaAccess =
  components["schemas"]["AudiobookMediaAccessResponse"];

export type AudiobookContentOrigin = "local" | "remote";

export interface AudiobookProgressUpsertRequest {
  track_index?: number;
  track_id?: string | null;
  media_revision?: string | null;
  position_seconds?: number;
  duration_seconds?: number;
  is_finished?: boolean;
  last_mode?: "listen" | "intensive" | "casual" | "timeline" | null;
  progress_event_id?: string | null;
  if_updated_at?: string | null;
}

export interface AudiobookReadOptions {
  signal?: AbortSignal;
  refresh?: boolean;
}
export interface AudiobookContentReader {
  book(id: string, options: AudiobookReadOptions): Promise<AudiobookBook>;
  transcript(
    book: string,
    track: string,
    options: AudiobookReadOptions,
  ): Promise<AudiobookTrackTranscript>;
}
let localContentReader: AudiobookContentReader | undefined;
export function bindAudiobookContentReader(reader: AudiobookContentReader) {
  localContentReader = reader;
  return () => {
    if (localContentReader === reader) localContentReader = undefined;
  };
}

export const audiobookApi = {
  async list() {
    return apiGet("/api/content/audiobook/") as Promise<AudiobookLibraryItem[]>;
  },

  async listLibrary(limit = 50, offset = 0) {
    return apiGet(
      `/api/content/audiobook/library?limit=${Math.max(1, Math.min(200, Math.trunc(limit)))}&offset=${Math.max(0, Math.trunc(offset))}`,
      { cache: "no-store" },
    ) as Promise<AudiobookLibraryResponse>;
  },

  async previewFeed(feedUrl: string) {
    return apiPost("/api/content/audiobook/feeds/preview", {
      feed_url: feedUrl,
    }) as Promise<AudiobookFeedPreview>;
  },

  async subscribeFeed(feedUrl: string, preview: AudiobookFeedPreview) {
    return apiPost("/api/content/audiobook/subscriptions", {
      feed_url: feedUrl,
      preview_revision: preview.preview_revision,
      preview_token: preview.preview_token,
    }) as Promise<AudiobookSubscriptionResult>;
  },

  async unsubscribeFeed(feedId: number) {
    return apiDelete(
      `/api/content/audiobook/subscriptions/${Math.max(1, Math.trunc(feedId))}`,
    ) as Promise<{
      status: "unsubscribed" | "not_subscribed";
      feed_id: number;
    }>;
  },

  async refreshFeed(feedId: number) {
    return apiPost(
      `/api/content/audiobook/feeds/${Math.max(1, Math.trunc(feedId))}/refresh`,
      {},
    ) as Promise<{
      status: "refreshed" | "unchanged" | "busy";
      feed_id: number;
      feed_revision: string;
      chapter_count: number;
    }>;
  },

  async getBookDetails(
    bookId: string,
    options: AudiobookReadOptions = {},
  ): Promise<AudiobookBook> {
    if (localContentReader) return localContentReader.book(bookId, options);
    return audiobookApi.fetchBookDetails(bookId, options);
  },

  async fetchBookDetails(bookId: string, options: AudiobookReadOptions = {}) {
    return apiGet(
      `/api/content/audiobook/books/${encodeURIComponent(bookId)}`,
      { cache: "no-store", signal: options.signal },
    ) as Promise<AudiobookBook>;
  },

  async refreshTrackMedia(
    bookId: string,
    trackId: string,
    options: { signal?: AbortSignal } = {},
  ) {
    return apiPost(
      `/api/content/audiobook/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(trackId)}/refresh-media`,
      {},
      options,
    ) as Promise<AudiobookTrackMediaAccess>;
  },

  async getTrackMediaAccess(
    bookId: string,
    trackId: string,
    options: { signal?: AbortSignal } = {},
  ) {
    return apiGet(
      `/api/content/audiobook/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(trackId)}/media-access`,
      { cache: "no-store", signal: options.signal },
    ) as Promise<AudiobookTrackMediaAccess>;
  },

  async getTrackTranscript(
    bookId: string,
    trackId: string,
    options: AudiobookReadOptions = {},
  ): Promise<AudiobookTrackTranscript> {
    if (localContentReader)
      return localContentReader.transcript(bookId, trackId, options);
    return apiGet(
      `/api/content/audiobook/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(trackId)}/transcription`,
      { cache: "no-store", signal: options.signal },
    ) as Promise<AudiobookTrackTranscript>;
  },

  async listTranscriptChoices(
    bookId: string,
    trackId: string,
    options: {
      signal?: AbortSignal;
      after?: string | null;
      limit?: number;
    } = {},
  ): Promise<AudiobookTranscriptChoicesResponse> {
    const requested = options.limit ?? 20;
    const limit = Number.isFinite(requested)
      ? Math.max(1, Math.min(50, Math.trunc(requested)))
      : 20;
    const query = new URLSearchParams({ limit: String(limit) });
    if (options.after) query.set("after", options.after);
    return runWithRequestDeadline(
      (signal) =>
        apiGet(
          `/api/content/audiobook/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(trackId)}/transcripts?${query}`,
          { signal, cache: "no-store" },
        ),
      15_000,
      options.signal,
    );
  },

  async selectTranscript(
    bookId: string,
    trackId: string,
    selection: AudiobookTranscriptSelectionRequest,
    options: { signal?: AbortSignal } = {},
  ): Promise<AudiobookTranscriptSelectionResponse> {
    // All three fields are required, including a genuinely null private CAS
    // basis when an imported default is effective. Never retry a conflict.
    return runWithRequestDeadline(
      (signal) =>
        apiPut(
          `/api/content/audiobook/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(trackId)}/transcript-selection`,
          selection,
          { signal, cache: "no-store" },
        ),
      15_000,
      options.signal,
    );
  },

  async transcribeTrack(bookId: string, trackId: string, force = false) {
    return apiPost(
      `/api/content/audiobook/books/${encodeURIComponent(bookId)}/chapters/${encodeURIComponent(trackId)}/transcribe`,
      { force },
    ) as Promise<components["schemas"]["AudiobookTranscriptionStartResponse"]>;
  },

  async getBook(bookId: string, track = 0) {
    return apiGet(
      `/api/content/audiobook/${encodeURIComponent(bookId)}?track=${track}`,
    ) as Promise<AudiobookBundle>;
  },

  async getMediaAccess(
    bookId: string,
    track = 0,
    options: { signal?: AbortSignal } = {},
  ): Promise<AudiobookMediaAccess> {
    const result: unknown = await apiGet(
      `/api/content/audiobook/${encodeURIComponent(bookId)}/media-access?track=${Math.max(0, Math.trunc(track))}`,
      { cache: "no-store", signal: options.signal },
    );
    if (
      !result ||
      typeof result !== "object" ||
      typeof (result as { audio_url?: unknown }).audio_url !== "string" ||
      typeof (result as { expires_in?: unknown }).expires_in !== "number"
    ) {
      throw new ApiError(502, "Audiobook playback is unavailable.", undefined, {
        code: "response.invalid",
        params: Object.freeze({}),
        retryable: true,
      });
    }
    return result as AudiobookMediaAccess;
  },

  async transcribe(bookId: string, track = 0, force = false) {
    return apiPost(
      `/api/content/audiobook/${encodeURIComponent(bookId)}/transcribe?track=${track}`,
      { force },
    ) as Promise<components["schemas"]["AudiobookTranscriptionStartResponse"]>;
  },

  async getProgress(
    bookId: string,
    originOrOptions: AudiobookContentOrigin | RequestInit = "remote",
    requestOptions?: RequestInit,
  ) {
    const explicitOrigin = typeof originOrOptions === "string";
    const origin = explicitOrigin ? originOrOptions : "remote";
    const options = explicitOrigin ? requestOptions : originOrOptions;
    const originQuery =
      explicitOrigin && origin !== "remote"
        ? `?origin=${encodeURIComponent(origin)}`
        : "";
    return apiGet(
      `/api/content/audiobook/${encodeURIComponent(bookId)}/progress${originQuery}`,
      options,
    ) as Promise<AudiobookProgressResponse>;
  },

  async putProgress(
    bookId: string,
    data: AudiobookProgressUpsertRequest,
    origin: AudiobookContentOrigin = "remote",
  ) {
    const originQuery =
      origin === "remote" ? "" : `?origin=${encodeURIComponent(origin)}`;
    return apiPut(
      `/api/content/audiobook/${encodeURIComponent(bookId)}/progress${originQuery}`,
      data,
    ) as Promise<AudiobookProgressResponse>;
  },
};
