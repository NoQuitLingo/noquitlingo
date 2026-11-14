import { apiGet, apiPost } from "../auth";
import {
  getLocalLearningAccess,
  type LearningVersion,
  type LearningSnapshot,
  type LocalLearningSaved,
} from "./local-learning";

export type SentenceReviewAction = "forgot" | "remembered" | "easy";
export type SentenceReviewRating = "Again" | "Good" | "Easy";

export interface ReviewQueueItem {
  id: number;
  source_id: string;
  source_type?: string | null;
  sentence_index: number;
  sentence_text: string;
  source_title?: string | null;
  chapter_title?: string | null;
  cover_url?: string | null;
  highlighted_items: string[];
  difficulty_type: string;
  due_at: string;
  enrolled_at: string;
  is_first_review: boolean;
  learning_version?: LearningVersion;
  eligible?: boolean;
  recorded_action?: SentenceReviewAction;
  recorded_result?: LocalLearningSaved;
}

export interface ReviewQueueResponse {
  items: ReviewQueueItem[];
  count: number;
}

export interface ReviewStats {
  total_items: number;
  due_items: number;
  total_reviews: number;
}

export interface CreateReviewRequest {
  source_id: string;
  sentence_index: number;
  sentence_text: string;
  highlighted_items?: string[];
  difficulty_type?: string;
  enrollment_reason: "lookup" | "explicit_sentence";
}

export interface CreateReviewResponse {
  id: number;
  due_at: string;
}

export interface CompleteReviewResponse {
  item_id: number;
  transition_id: number;
  action: SentenceReviewAction;
  rating: SentenceReviewRating;
  answered_at: string;
  next_due_at: string;
  corrected_at?: string | null;
}

export interface ReviewContextResponse {
  source_id?: string | null;
  content_revision?: string | null;
  sentence_index?: number | null;
  locator_status?: "exact" | "unavailable";
  previous_sentence?: string | null;
  target_sentence: string;
  next_sentence?: string | null;
  source_title?: string | null;
  chapter_title?: string | null;
}

export const reviewApi = {
  create(payload: CreateReviewRequest): Promise<CreateReviewResponse> {
    return apiPost("/api/review/create", payload);
  },

  getQueue(
    limit: number = 20,
    options?: { refresh?: boolean },
  ): Promise<ReviewQueueResponse> {
    return (
      getLocalLearningAccess()?.read({
        type: "sentence.queue",
        limit,
        random: false,
        ...options,
      }) ?? apiGet(`/api/review/queue?limit=${limit}`)
    );
  },

  getRandom(
    limit: number = 20,
    options?: { refresh?: boolean },
  ): Promise<ReviewQueueResponse> {
    return (
      getLocalLearningAccess()?.read({
        type: "sentence.queue",
        limit,
        random: true,
        ...options,
      }) ?? apiGet(`/api/review/random?limit=${limit}`)
    );
  },

  async getItem(itemId: number): Promise<ReviewQueueItem> {
    const local = getLocalLearningAccess();
    if (local) return local.read({ type: "sentence.item", itemId });
    const snapshot = await apiGet<LearningSnapshot>(
      `/api/learning/local/prepare/sentence/${itemId}`,
    );
    return {
      ...(snapshot.data.item as unknown as ReviewQueueItem),
      eligible: snapshot.data.eligible === true,
      learning_version: {
        basis: snapshot.basis,
        content_revision: snapshot.content_revision,
      },
    };
  },

  getContext(
    itemId: number,
    options?: RequestInit,
  ): Promise<ReviewContextResponse> {
    return (
      getLocalLearningAccess()?.read(
        { type: "sentence.context", itemId },
        options?.signal ?? undefined,
      ) ?? apiGet(`/api/review/context/${itemId}`, options)
    );
  },

  complete(
    itemId: number,
    action: SentenceReviewAction,
    version?: LearningVersion,
  ): Promise<CompleteReviewResponse | LocalLearningSaved> {
    const local = getLocalLearningAccess();
    if (local)
      return local.save(
        "sentence",
        String(itemId),
        { type: "sentence.answer", action },
        version,
      );
    return apiPost("/api/review/complete", {
      item_id: itemId,
      action,
    });
  },

  correct(
    itemId: number,
    transitionId: number | string,
    action: SentenceReviewAction,
    version?: LearningVersion,
  ): Promise<CompleteReviewResponse | LocalLearningSaved> {
    const local = getLocalLearningAccess();
    if (local)
      return local.save(
        "sentence",
        String(itemId),
        { type: "sentence.correct", action, answer: transitionId },
        version,
      );
    return apiPost("/api/review/correct", {
      item_id: itemId,
      transition_id: transitionId,
      action,
    });
  },

  getStats(options?: { refresh?: boolean }): Promise<ReviewStats> {
    return (
      getLocalLearningAccess()?.read({ type: "sentence.stats", ...options }) ??
      apiGet("/api/review/stats")
    );
  },
};
