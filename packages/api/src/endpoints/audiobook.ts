import { apiGet, apiPost, apiPut, ApiError } from "../auth";
import type { components } from "../schema";

export interface AudiobookTrack {
  index: number;
  title: string;
  start_time?: number;
}

export interface AudiobookLibraryItem {
  id: string;
  title: string;
  author?: string;
  canonical_id?: string;
  has_subtitles?: boolean;
  track_count?: number;
}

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
    [key: string]: unknown;
  };
}

export interface AudiobookProgressResponse {
  book_id: string;
  content_origin?: "local" | "remote";
  track_index: number;
  position_seconds: number;
  duration_seconds: number;
  is_finished: boolean;
  last_mode: string | null;
  updated_at: string | null;
}

export type AudiobookMediaAccess =
  components["schemas"]["AudiobookMediaAccessResponse"];

export interface AudiobookProgressUpsertRequest {
  track_index?: number;
  position_seconds?: number;
  duration_seconds?: number;
  is_finished?: boolean;
  last_mode?: string | null;
}

export const audiobookApi = {
  async list() {
    return apiGet("/api/content/audiobook/") as Promise<AudiobookLibraryItem[]>;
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

  async getProgress(bookId: string, options?: RequestInit) {
    return apiGet(
      `/api/content/audiobook/${encodeURIComponent(bookId)}/progress`,
      options,
    ) as Promise<AudiobookProgressResponse>;
  },

  async putProgress(bookId: string, data: AudiobookProgressUpsertRequest) {
    return apiPut(
      `/api/content/audiobook/${encodeURIComponent(bookId)}/progress`,
      data,
    ) as Promise<AudiobookProgressResponse>;
  },
};
