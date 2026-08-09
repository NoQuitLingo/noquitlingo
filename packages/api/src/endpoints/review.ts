import { apiGet, apiPost } from "../auth";

export interface ReviewQueueItem {
  id: number;
  source_id: string;
  sentence_index: number;
  sentence_text: string;
  source_title?: string | null;
  chapter_title?: string | null;
  cover_url?: string | null;
  thumbnail_url?: string | null;
  cover?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
  } | null;
  highlighted_items: string[];
  difficulty_type: string;
  interval_days: number;
  repetition: number;
  next_review_at: string;
  created_at: string;
}

export interface ReviewQueueResponse {
  items: ReviewQueueItem[];
  count: number;
}

export interface CreateReviewRequest {
  source_id: string;
  sentence_index: number;
  sentence_text: string;
  highlighted_items?: string[];
  difficulty_type?: string;
  enrollment_reason: "lookup" | "explicit_sentence";
}

export const reviewApi = {
  async create(payload: CreateReviewRequest): Promise<any> {
    return apiPost("/api/review/create", payload);
  },

  /**
   * Get review items that are due for review
   */
  async getQueue(limit: number = 20): Promise<ReviewQueueResponse> {
    return apiGet(`/api/review/queue?limit=${limit}`);
  },


  /**
   * Complete a review item
   */
  async completeReview(
    itemId: number,
    quality: number,
    durationMs: number = 0,
  ) {
    return apiPost("/api/review/complete", {
      item_id: itemId,
      quality,
      duration_ms: durationMs,
    });
  },

  /**
   * Undo the last review
   */
  async undoLastReview() {
    return apiPost("/api/review/undo", {});
  },

  /**
   * Get review statistics
   */
  async getStats() {
    return apiGet("/api/review/stats");
  },

  async getDebugSchedule() {
    return apiGet("/api/review/debug/schedule");
  },

  async getDebugMemoryCurve() {
    return apiGet("/api/review/debug/memory-curve");
  },
};
