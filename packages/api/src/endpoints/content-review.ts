import { apiGet, apiPost, apiPut } from "../auth";

export type ContentReviewQueueKind = "reading" | "podcast";

export interface ContentReviewItem {
  id: number | string;
  title: string;
  subtitle?: string | null;
  content_scope_id: string;
  next_due_at?: string | null;
  metadata?: Record<string, unknown>;
}

export interface ContentReviewQueueResponse<TItem = ContentReviewItem> {
  due_count?: number;
  total_count?: number;
  items?: TItem[];
}

export interface ContentReviewSessionStartResponse<
  TProgressState = Record<string, unknown>,
> {
  review_session_id?: number;
  progress_state?: TProgressState | null;
}

export interface ContentReviewSessionProgressRequest<
  TProgressState = Record<string, unknown>,
> {
  progress_state: TProgressState;
}

export interface ContentReviewCompletionSignal {
  signal_type: string;
  signal_key: string;
  sentence_index?: number;
  sentence_text?: string;
  review_fail_count?: number;
  mark_count?: number;
  start_time_seconds?: number | null;
  end_time_seconds?: number | null;
  metadata?: Record<string, unknown>;
}

export interface ContentReviewCompleteRequest {
  review_session_id: number;
  signal_count?: number;
  signals?: ContentReviewCompletionSignal[];
  result_summary?: Record<string, unknown>;
}

export interface ContentReviewAbandonRequest {
  review_session_id: number;
  result_summary?: Record<string, unknown>;
}

export interface PodcastReviewUnclearMarkPayload {
  sentence: string;
  sentence_index: number;
  source_id: string;
  marked_at_time: number;
  start_time: number;
  end_time: number;
  mark_count: number;
  jump_count: number;
  last_marked_at: string;
  auto_replay_count_used: number;
}

export interface PodcastReviewEnqueueRequest {
  unclear_marks: PodcastReviewUnclearMarkPayload[];
}

export const contentReviewApi = {
  async getQueue<TItem = ContentReviewItem>(
    kind: ContentReviewQueueKind,
    limit = 20,
  ): Promise<ContentReviewQueueResponse<TItem>> {
    return apiGet(`/api/content-review/${kind}/queue?limit=${limit}`);
  },

  async getItem<TItem = ContentReviewItem>(itemId: string | number) {
    return apiGet(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}`,
    ) as Promise<TItem>;
  },

  async getSignals<TSignal = unknown>(itemId: string | number) {
    return apiGet(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}/signals`,
    ) as Promise<TSignal[]>;
  },

  async startSession<TProgressState = Record<string, unknown>>(
    itemId: string | number,
  ) {
    return apiPost(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}/sessions`,
      {},
    ) as Promise<ContentReviewSessionStartResponse<TProgressState>>;
  },

  async saveSessionProgress<TProgressState = Record<string, unknown>>(
    itemId: string | number,
    sessionId: string | number,
    payload: ContentReviewSessionProgressRequest<TProgressState>,
  ) {
    return apiPut(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}/sessions/${encodeURIComponent(String(sessionId))}/progress`,
      payload,
    );
  },

  async completeItem(itemId: string | number, payload: ContentReviewCompleteRequest) {
    return apiPost(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}/complete`,
      payload,
    );
  },

  async abandonItem(itemId: string | number, payload: ContentReviewAbandonRequest) {
    return apiPost(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}/abandon`,
      payload,
    );
  },

  async enqueuePodcastReview(
    episodeId: string | number,
    payload: PodcastReviewEnqueueRequest,
  ) {
    return apiPost(
      `/api/content-review/podcast/${encodeURIComponent(String(episodeId))}/enqueue`,
      payload,
    );
  },
};
