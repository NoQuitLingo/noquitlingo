import { apiGet, apiPost, apiPut } from "../auth";
import {
  getLocalLearningAccess,
  learningSessionReference,
  type LearningVersion,
  type LocalLearningSaved,
} from "./local-learning";

export interface ReadingReviewItem {
  id: number;
  unit_source_id: string;
  source_type: string;
  title: string;
  subtitle?: string | null;
  due_at: string;
  last_review_at?: string | null;
  enrolled_at: string;
  metadata: Record<string, unknown>;
}

export interface ReadingReviewSignal {
  signal_key: string;
  query_type: "word" | "phrase";
  normalized_query: string;
  sentence_index: number;
  sentence_text: string;
  observed_at: string;
  metadata: Record<string, unknown>;
}

export interface ReadingReviewTarget {
  query_type: "word" | "phrase";
  normalized_query: string;
  sentence_index: number;
  sentence_text: string;
}

export interface ReadingReviewQueueResponse {
  items: ReadingReviewItem[];
  due_count: number;
  total_count: number;
}

export interface StartReadingReviewSessionResponse {
  session_id: number | string;
  item: ReadingReviewItem;
  resumed: boolean;
  progress?: { sentence_index?: number | null } | null;
  signals: ReadingReviewSignal[];
  review_targets?: ReadingReviewTarget[];
  highlight_sentence_indexes?: number[];
}

export interface ReadingReviewSignalRequest {
  unit_source_id: string;
  sentence_index: number;
  sentence_text: string;
  query: string;
  metadata?: Record<string, unknown>;
}

export interface CompleteReadingReviewSessionResponse {
  item_id: number;
  session_id: number;
  transition_id: number;
  signal_count: number;
  rating: "Again" | "Hard" | "Good";
  answered_at: string;
  next_due_at: string;
}

export const readingReviewApi = {
  async getQueue(limit = 20): Promise<ReadingReviewQueueResponse> {
    return (
      getLocalLearningAccess()?.read({ type: "reading.queue", limit }) ??
      apiGet(`/api/reading-review/queue?limit=${limit}`)
    );
  },

  async startSession(
    itemId: string | number,
    version?: LearningVersion,
  ): Promise<StartReadingReviewSessionResponse> {
    const local = getLocalLearningAccess();
    if (local) return local.start("reading", itemId, version);
    return apiPost(
      `/api/reading-review/items/${encodeURIComponent(String(itemId))}/sessions`,
      {},
    );
  },

  async recordSignal(
    sessionId: string | number,
    payload: ReadingReviewSignalRequest,
  ): Promise<ReadingReviewSignal> {
    const local = getLocalLearningAccess();
    if (local) {
      const saved = await local.session("reading", sessionId, {
        type: "reading.signal",
        session: learningSessionReference(sessionId),
        value: payload,
      });
      if (!saved.signal) throw new Error("reading_signal_not_saved");
      return saved.signal as ReadingReviewSignal;
    }
    return apiPost(
      `/api/reading-review/sessions/${encodeURIComponent(String(sessionId))}/signals`,
      payload,
    );
  },

  async saveProgress(
    sessionId: string | number,
    sentenceIndex: number | null,
    unitSourceId?: string,
  ) {
    const local = getLocalLearningAccess();
    if (local)
      return local.session("reading", sessionId, {
        type: "reading.progress",
        session: learningSessionReference(sessionId),
        sentence_index: sentenceIndex,
      });
    return apiPut(
      `/api/reading-review/sessions/${encodeURIComponent(String(sessionId))}/progress`,
      {
        progress: { sentence_index: sentenceIndex },
        ...(unitSourceId ? { unit_source_id: unitSourceId } : {}),
      },
    );
  },

  async completeSession(
    sessionId: string | number,
  ): Promise<CompleteReadingReviewSessionResponse | LocalLearningSaved> {
    const local = getLocalLearningAccess();
    if (local)
      return local.session("reading", sessionId, {
        type: "reading.complete",
        session: learningSessionReference(sessionId),
      });
    return apiPost(
      `/api/reading-review/sessions/${encodeURIComponent(String(sessionId))}/complete`,
      {},
    );
  },
};
