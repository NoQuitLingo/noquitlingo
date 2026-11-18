import {
  apiGet,
  apiPost,
  authFetch,
  ApiError,
  apiErrorFromResponse,
} from "../auth";
import type { components } from "../schema";
import {
  getLocalLearningAccess,
  type LocalLearningSaved,
} from "./local-learning";

type RecordDefaults =
  | "word_clicks"
  | "phrase_clicks"
  | "dwell_time_ms"
  | "word_count"
  | "user_id"
  | "interaction_events";
export type StudyLearningInput = Omit<
  components["schemas"]["RecordRequest"],
  RecordDefaults
> &
  Partial<Pick<components["schemas"]["RecordRequest"], RecordDefaults>> & {
    content_revision?: string;
  };

export interface StudyLearningRecorded {
  status: string;
  progress?: components["schemas"]["StudyProgressResponse"];
  /** First deterministic enrolled target when this record enrolls several. */
  review_item_id?: string | null;
}

export type SentenceReviewEvidenceResponse =
  components["schemas"]["SentenceReviewEvidenceResponse"];

export interface SentenceReviewEvidenceInput {
  source_id: string;
  content_revision?: string;
  sentence_index: number;
  sentence_text: string;
  reason: "lookup" | "sentence_unclear";
  highlighted_items?: string[];
  difficulty_type?: string;
}

export type CollocationRequestOptions = Pick<RequestInit, "signal">;

export type CollocationBatchFailure =
  components["schemas"]["CollocationBatchFailure"];
export type CollocationBatchResponse =
  components["schemas"]["DetectCollocationsBatchResponse"];

export const sentenceStudyApi = {
  // Get books for sentence study
  async getBooks() {
    return apiGet("/api/content/catalog/epub");
  },

  // Get articles for a book (with status)
  async getArticles(itemId?: string) {
    const targetId = itemId || "";
    const params = new URLSearchParams({
      item_id: targetId,
      include_status: "true",
    });
    return apiGet(`/api/content/units/epub?${params.toString()}`);
  },

  // Get study progress
  async getProgress(sourceId: string) {
    const local = getLocalLearningAccess();
    if (local)
      return local.read<components["schemas"]["StudyProgressResponse"]>({
        type: "study.progress",
        sourceId,
      });
    return apiGet(
      `/api/sentence-study/${encodeURIComponent(sourceId)}/progress`,
    );
  },

  // Record learning result
  async recordLearning(
    data: StudyLearningInput,
  ): Promise<StudyLearningRecorded | LocalLearningSaved> {
    const { content_revision, ...value } = data;
    const local = getLocalLearningAccess();
    if (!local) return apiPost("/api/sentence-study/record", value);
    const { source_type, sentence_text, initial_response } = value;
    if (
      (source_type !== "epub" && source_type !== "plain_text") ||
      !sentence_text ||
      (initial_response !== "clear" && initial_response !== "unclear")
    )
      throw new ApiError(422, "learning_record_invalid");
    return local.save(
      "study",
      data.source_id,
      {
        type: "study.record",
        value: {
          ...value,
          source_type,
          sentence_text,
          initial_response,
          dwell_time_ms: value.dwell_time_ms ?? 0,
          word_count: value.word_count ?? 0,
          user_id: value.user_id ?? "default_user",
          word_clicks: value.word_clicks ?? [],
          phrase_clicks: value.phrase_clicks ?? [],
          interaction_events: value.interaction_events ?? [],
        },
      },
      { content_revision: content_revision ?? "" },
    );
  },

  async recordReviewEvidence(
    data: SentenceReviewEvidenceInput,
  ): Promise<SentenceReviewEvidenceResponse | LocalLearningSaved> {
    const { content_revision, ...value } = data;
    return (
      getLocalLearningAccess()?.save(
        "study",
        data.source_id,
        {
          type: "study.enroll",
          value: {
            ...value,
            difficulty_type: value.difficulty_type ?? "vocabulary",
          },
        },
        { content_revision: content_revision ?? "" },
      ) ??
      apiPost<SentenceReviewEvidenceResponse>(
        "/api/sentence-study/review-evidence",
        value,
      )
    );
  },

  // Simplify sentence (streaming handled by parser)
  async simplify(data: any) {
    const response = await authFetch("/api/sentence-study/simplify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    if (!response.ok)
      throw await apiErrorFromResponse(response, "Explanation unavailable");
    return response;
  },

  // Get completed session highlights
  async getStudyHighlights(
    sourceId: string,
    totalSentences: number,
    options?: Pick<RequestInit, "signal">,
  ): Promise<components["schemas"]["StudyHighlightsResponse"]> {
    const local = getLocalLearningAccess();
    if (local)
      return local.read(
        { type: "study.highlights", sourceId, total: totalSentences },
        options?.signal ?? undefined,
      );
    return apiGet(
      `/api/sentence-study/${encodeURIComponent(sourceId)}/study-highlights?total_sentences=${totalSentences}`,
      { ...options, cache: "no-store" },
    );
  },

  // Detect collocations
  async detectCollocations(sentence: string) {
    try {
      return await apiPost("/api/sentence-study/detect-collocations", {
        sentence,
      });
    } catch {
      return { collocations: [] };
    }
  },

  // Detect collocations for multiple sentences at once (batch)
  async detectCollocationsBatch(
    sentences: string[],
    options?: CollocationRequestOptions,
  ): Promise<CollocationBatchResponse> {
    const data = {
      sentences,
      allow_partial_results: true,
    };
    if (options) {
      return await apiPost(
        "/api/sentence-study/detect-collocations-batch",
        data,
        options,
      );
    }
    return await apiPost("/api/sentence-study/detect-collocations-batch", data);
  },

  // Prefetch collocations (fire-and-forget)
  prefetchCollocations(
    sentences: string[],
    options?: CollocationRequestOptions,
  ) {
    if (!sentences?.length) return Promise.resolve();
    const data = {
      sentences: sentences.slice(0, 5),
    };
    if (options) {
      return apiPost(
        "/api/sentence-study/prefetch-collocations",
        data,
        options,
      );
    }
    return apiPost("/api/sentence-study/prefetch-collocations", data);
  },
};
