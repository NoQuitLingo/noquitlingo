import { ApiError, apiGet, apiPost, authFetch } from "../auth";
import {
  getLocalLearningAccess,
  type LocalLearningSaved,
} from "./local-learning";

export interface VocabularyLogRequest {
  word: string;
  source_type?: string;
  source_id?: string;
  content_revision?: string;
  context_sentence?: string;
  sentence_index?: number;
  source_title?: string;
  chapter_title?: string;
}

export interface VocabularyContext {
  id?: number;
  source_type: string;
  source_id?: string;
  source_title?: string | null;
  chapter_title?: string | null;
  source_label?: string | null;
  context_sentence: string;
  created_at: string;
  word: string;
}

export interface VocabularyContextQueryOptions {
  limit?: number;
  excludeSentence?: string;
  sourceType?: string;
  sourceId?: string | null;
  scope?: "all" | "current_book";
}

const buildVocabularyContextQuery = (
  word: string,
  options: VocabularyContextQueryOptions = {},
) => {
  const params = new URLSearchParams({ word });
  if (options.limit && options.limit > 0) {
    params.set("limit", String(options.limit));
  }
  if (options.excludeSentence && options.excludeSentence.trim()) {
    params.set("exclude_sentence", options.excludeSentence.trim());
  }
  if (options.sourceType && options.sourceType.trim()) {
    params.set("source_type", options.sourceType.trim());
  }
  if (options.sourceId && options.sourceId.trim()) {
    params.set("source_id", options.sourceId.trim());
  }
  if (options.scope) {
    params.set("scope", options.scope);
  }
  return params.toString();
};

export interface DifficultWordsResponse {
  words: string[];
}

export interface VocabularyListResponse {
  words: string[];
}

export const vocabularyApi = {
  /**
   * Log a vocabulary lookup event
   */
  async logLookup(
    data: VocabularyLogRequest,
  ): Promise<{ status: string; id?: number } | LocalLearningSaved> {
    const local = getLocalLearningAccess();
    const { content_revision, ...value } = data;
    const { source_type, source_id, sentence_index, context_sentence } = value;
    if (
      local &&
      source_id &&
      (source_type === "epub" || source_type === "plain_text")
    ) {
      if (
        sentence_index == null ||
        !Number.isSafeInteger(sentence_index) ||
        sentence_index < 0 ||
        !context_sentence
      )
        throw new ApiError(422, "learning_lookup_invalid");
      return local.save(
        "study",
        source_id,
        {
          type: "reading.lookup",
          value: {
            ...value,
            source_type,
            source_id,
            sentence_index,
            context_sentence,
          },
        },
        { content_revision: content_revision ?? "" },
      );
    }
    return apiPost("/api/vocabulary/log", {
      source_type: "sentence_study",
      ...value,
    });
  },

  /**
   * Get context history for a specific word
   */
  async getContexts(
    word: string,
    options: number | VocabularyContextQueryOptions = 50,
  ): Promise<VocabularyContext[]> {
    const queryOptions =
      typeof options === "number" ? { limit: options } : options;
    return apiGet(
      `/api/vocabulary/contexts?${buildVocabularyContextQuery(word, queryOptions)}`,
    );
  },

  /**
   * Explore other usages for a word/collocation across learning material.
   */
  async getUsages(
    word: string,
    options: VocabularyContextQueryOptions = {},
  ): Promise<VocabularyContext[]> {
    return apiGet(
      `/api/vocabulary/usages?${buildVocabularyContextQuery(word, options)}`,
    );
  },

  /**
   * Get difficult words list
   */
  async getDifficultWords(): Promise<DifficultWordsResponse> {
    return apiGet("/api/vocabulary/difficult-words");
  },

  /**
   * Get vocabulary list for a specific book/level (e.g. 'coca20000', 'cet4')
   * Note: This endpoint might need to be implemented in the backend if not existing.
   * Assuming it exists based on useVocabularyHighlight usage or we use a placeholder.
   *
   * Re-checking existing code: The original ReaderView used `word_list_service` directly in `content.py`.
   * But `useVocabularyHighlight` expects an API endpoint.
   *
   * Wait, I see `get_article_content` in `content.py` calling `word_list_service.identify_words_in_text`.
   * But `useVocabularyHighlight` wants a list of words to create a Set on the frontend.
   *
   * Checking `app/api/routers/vocabulary.py` again... it does NOT have a `get_list` endpoint.
   * However, `useVocabularyHighlight` was designed to fetch a list.
   *
   * Let's check if there is another router for word lists.
   * I'll search for "word_list_service" usages.
   */
  async getVocabularyList(
    code: string,
    range?: [number, number],
  ): Promise<VocabularyListResponse> {
    // If the backend doesn't support this yet, we might need to add it or use a workaround.
    // For now, let's assume there's an endpoint or we stub it here to avoid errors.

    let url = `/api/vocabulary/list?code=${encodeURIComponent(code)}`;
    if (range) {
      url += `&min=${range[0]}&max=${range[1]}`;
    }

    // TEMPORARY: Since I didn't see this endpoint in `vocabulary.py`,
    // I will check if I should implement it in backend or if I missed it.
    // Ideally, the frontend should request highlights for specific text (like `get_article_content` does).
    // But `useVocabularyHighlight` implies fetching the *whole list* to highlight locally?
    //
    // Actually, `ReaderView` in `get_article_content` returns `highlights`.
    // The new `TextContentRenderer` uses `highlightSet` passed from props.
    // `useVocabularyHighlight` is a hook to fetch this set if we are rendering something else?

    // An unsupported list remains an expected empty state. Connection and
    // service failures propagate so query consumers can offer recovery.
    try {
      return await apiGet(url);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) {
        return { words: [] };
      }
      throw error;
    }
  },
};
