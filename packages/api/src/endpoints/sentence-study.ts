import { apiGet, apiPost, authFetch } from "../auth";
import type { components } from "../schema";

export interface SentenceReviewEvidenceInput {
  source_id: string;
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
    return apiGet(
      `/api/sentence-study/${encodeURIComponent(sourceId)}/progress`,
    );
  },

  // Record learning result
  async recordLearning(data: any) {
    return apiPost("/api/sentence-study/record", data);
  },

  async recordReviewEvidence(data: SentenceReviewEvidenceInput) {
    return apiPost("/api/sentence-study/review-evidence", data);
  },

  // Simplify sentence (streaming handled by parser)
  async simplify(data: any) {
    return authFetch("/api/sentence-study/simplify", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  },

  // Get completed session highlights
  async getStudyHighlights(
    sourceId: string,
    totalSentences: number,
    options?: Pick<RequestInit, "signal">,
  ): Promise<components["schemas"]["StudyHighlightsResponse"]> {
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
