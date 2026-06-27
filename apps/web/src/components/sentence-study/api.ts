/**
 * Sentence Study API Client
 * Unified API calls for the SentenceStudy module
 */
import { authFetch, apiGet, apiPost, apiPut } from "../../api/auth";

const BASE_URL = "";

type JsonRecord = Record<string, unknown>;

interface StudyHighlightsResponse {
  word_clicks: string[];
  phrase_clicks: string[];
  is_complete?: boolean;
}

export const sentenceStudyApi = {
  async getProgress(sourceId: string) {
    return apiGet(
      `${BASE_URL}/api/sentence-study/${encodeURIComponent(sourceId)}/progress`,
    );
  },

  async getContentProgress(sourceId: string) {
    return apiGet(
      `${BASE_URL}/api/content/progress?source_type=epub&source_id=${encodeURIComponent(sourceId)}`,
    );
  },

  async putContentProgress(sourceId: string, sentenceIndex: number) {
    return apiPut(`${BASE_URL}/api/content/progress`, {
      source_type: "epub",
      source_id: sourceId,
      anchor: { kind: "sentence", index: sentenceIndex },
    });
  },

  async postContentActivity(
    sourceId: string,
    localDate: string,
    activeSecondsDelta: number,
  ) {
    return apiPost(`${BASE_URL}/api/content/activity`, {
      source_type: "epub",
      source_id: sourceId,
      mode: "sentence_study",
      local_date: localDate,
      active_seconds_delta: activeSecondsDelta,
    });
  },

  async recordLearning(data: JsonRecord) {
    return apiPost(`${BASE_URL}/api/sentence-study/record`, data);
  },

  async simplify(data: JsonRecord) {
    return apiPost(`${BASE_URL}/api/sentence-study/simplify`, data);
  },

  async simplifyStreaming(data: JsonRecord, signal?: AbortSignal) {
    return authFetch(`${BASE_URL}/api/sentence-study/simplify`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
      signal,
    });
  },

  async getBooks() {
    return apiGet(`${BASE_URL}/api/content/catalog/epub`);
  },

  async getArticles(itemId?: string) {
    const targetId = itemId || "";
    const params = new URLSearchParams({
      item_id: targetId,
      include_status: "true",
    });
    return apiGet(`${BASE_URL}/api/content/units/epub?${params.toString()}`);
  },

  async getArticle(sourceId: string) {
    const params = new URLSearchParams({ source_id: sourceId });
    return apiGet(`${BASE_URL}/api/content/bundle?${params}`);
  },

  async getOverview(
    title: string,
    fullText: string | undefined,
    totalSentences: number,
    signal?: AbortSignal,
  ) {
    // Return raw response for streaming support
    return authFetch(`${BASE_URL}/api/sentence-study/overview`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        title,
        full_text: fullText || "",
        total_sentences: totalSentences,
      }),
      signal,
    });
  },

  async getLastSession() {
    try {
      return await apiGet(`${BASE_URL}/api/sentence-study/last-session`);
    } catch {
      return null;
    }
  },

  // Prefetch collocations for upcoming sentences (fire-and-forget)
  prefetchCollocations(sentences: string[]) {
    if (!sentences || sentences.length === 0) return;
    apiPost(`${BASE_URL}/api/sentence-study/prefetch-collocations`, {
      sentences: sentences.slice(0, 5),
    }).catch(() => {}); // Ignore errors, this is best-effort
  },

  // Get all words/phrases looked up during study (for COMPLETED view)
  async getStudyHighlights(
    sourceId: string,
    totalSentences: number,
  ): Promise<StudyHighlightsResponse> {
    try {
      return await apiGet(
        `${BASE_URL}/api/sentence-study/${encodeURIComponent(sourceId)}/study-highlights?total_sentences=${totalSentences}`,
      );
    } catch {
      return { word_clicks: [], phrase_clicks: [], is_complete: false };
    }
  },

  // Fetch collocations for a sentence
  async detectCollocations(sentence: string) {
    try {
      return await apiPost(
        `${BASE_URL}/api/sentence-study/detect-collocations`,
        {
          sentence,
        },
      );
    } catch {
      return { collocations: [] };
    }
  },

  // Stream word explanation
  async streamExplainWord(data: JsonRecord) {
    // Return raw response for streaming
    return authFetch(`${BASE_URL}/api/sentence-study/explain-word`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
  },

  // Fetch dictionary entry
  async getDictionary(word: string) {
    try {
      const response = await apiGet(
        `${BASE_URL}/api/dictionary/sources/lookup/${encodeURIComponent(word)}`,
      );
      const results = Array.isArray(response?.results) ? response.results : [];
      return results.find((result: any) => result?.found && result?.entry) || null;
    } catch {
      return null;
    }
  },

  async markWordAsMastered(word: string) {
    return apiPut(`${BASE_URL}/api/proficiency/word`, {
      word,
      status: "mastered",
    });
  },
};

export default sentenceStudyApi;
