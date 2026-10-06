import { apiGet, apiPost, apiPut, ApiError } from "../auth";
import type { components } from "../schema";
import {
  getLocalLearningAccess,
  learningSessionReference,
  type LearningVersion,
} from "./local-learning";

type PodcastProgress = Omit<
  components["schemas"]["PodcastReviewProgressState"],
  "review_complete"
> & { review_complete?: boolean };

export interface ContentReviewItem {
  id: number | string;
  learning_version?: LearningVersion;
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
  TProgressState extends PodcastProgress = PodcastProgress,
> {
  review_session_id?: number | string;
  progress_state?: TProgressState | null;
}

export interface ContentReviewSessionProgressRequest<
  TProgressState extends PodcastProgress = PodcastProgress,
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
  review_session_id: number | string;
  signal_count?: number;
  signals?: ContentReviewCompletionSignal[];
  result_summary?: Record<string, unknown>;
}

export interface ContentReviewAbandonRequest {
  review_session_id: number | string;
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
  async getPodcastQueue<TItem = ContentReviewItem>(
    limit = 20,
  ): Promise<ContentReviewQueueResponse<TItem>> {
    return (
      getLocalLearningAccess()?.read({ type: "podcast.queue", limit }) ??
      apiGet(`/api/content-review/podcast/queue?limit=${limit}`)
    );
  },

  async getItem<TItem = ContentReviewItem>(itemId: string | number) {
    const local = getLocalLearningAccess();
    if (local) return local.read<TItem>({ type: "podcast.item", itemId });
    return apiGet(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}`,
    ) as Promise<TItem>;
  },

  async getSignals<TSignal = unknown>(itemId: string | number) {
    const local = getLocalLearningAccess();
    if (local)
      return local.read<TSignal[]>({ type: "podcast.signals", itemId });
    return apiGet(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}/signals`,
    ) as Promise<TSignal[]>;
  },

  async startSession<TProgressState extends PodcastProgress = PodcastProgress>(
    itemId: string | number,
    version?: LearningVersion,
  ) {
    const local = getLocalLearningAccess();
    if (local)
      return local.start<ContentReviewSessionStartResponse<TProgressState>>(
        "podcast",
        itemId,
        version,
      );
    return apiPost(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}/sessions`,
      {},
    ) as Promise<ContentReviewSessionStartResponse<TProgressState>>;
  },

  async saveSessionProgress<
    TProgressState extends PodcastProgress = PodcastProgress,
  >(
    itemId: string | number,
    sessionId: string | number,
    payload: ContentReviewSessionProgressRequest<TProgressState>,
  ) {
    const local = getLocalLearningAccess();
    if (local)
      return local.session("podcast", sessionId, {
        type: "podcast.progress",
        session: learningSessionReference(sessionId),
        value: {
          ...payload.progress_state,
          review_complete: payload.progress_state.review_complete ?? false,
        },
      });
    return apiPut(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}/sessions/${encodeURIComponent(String(sessionId))}/progress`,
      payload,
    );
  },

  async completeItem(
    itemId: string | number,
    payload: ContentReviewCompleteRequest,
  ) {
    const local = getLocalLearningAccess();
    if (local) {
      const signals = (payload.signals ?? []).map(
        (signal): components["schemas"]["ContentReviewSignalUpsert"] => {
          if (
            signal.signal_type !== "podcast_unclear_sentence" ||
            signal.sentence_index == null ||
            !Number.isSafeInteger(signal.sentence_index) ||
            signal.sentence_index < 0 ||
            !signal.sentence_text
          )
            throw new ApiError(422, "learning_signal_invalid");
          return {
            ...signal,
            signal_type: "podcast_unclear_sentence",
            sentence_index: signal.sentence_index,
            sentence_text: signal.sentence_text,
            mark_count: signal.mark_count ?? 0,
            review_fail_count: signal.review_fail_count ?? 0,
          };
        },
      );
      return local.session("podcast", payload.review_session_id, {
        type: "podcast.complete",
        session: learningSessionReference(payload.review_session_id),
        signals,
        result_summary: payload.result_summary ?? {},
      });
    }
    return apiPost(
      `/api/content-review/items/${encodeURIComponent(String(itemId))}/complete`,
      payload,
    );
  },

  async abandonItem(
    itemId: string | number,
    payload: ContentReviewAbandonRequest,
  ) {
    const local = getLocalLearningAccess();
    if (local)
      return local.session("podcast", payload.review_session_id, {
        type: "podcast.abandon",
        session: learningSessionReference(payload.review_session_id),
        result_summary: payload.result_summary ?? {},
      });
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
