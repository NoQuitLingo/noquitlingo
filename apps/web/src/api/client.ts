import {
  lexicalMasteryApi,
  vocabularyApi,
  type VocabularyContextQueryOptions,
  type LexicalMasteryResponse,
  type SetLexicalMasteryRequest,
} from "@lumoralingo/api";

import { apiDelete, apiGet } from "./auth";
import { type LearningLanguage } from "@lumoralingo/language-core";

export { apiPost, apiPut } from "./auth";

export const setLexicalMastery = (
  payload: SetLexicalMasteryRequest,
): Promise<LexicalMasteryResponse> => lexicalMasteryApi.set(payload);

// Vocabulary
export const getWordContexts = (
  word: string,
  options: VocabularyContextQueryOptions,
) => vocabularyApi.getContexts(word, options);
export const getWordUsages = (
  word: string,
  options: VocabularyContextQueryOptions,
) => vocabularyApi.getUsages(word, options);

export interface DeleteVocabularyLookupResponse {
  status: string;
  deleted_log_id: number;
  review_item_updated: boolean;
  review_item_deleted: boolean;
}

export const deleteVocabularyLookup = async (
  logId: number,
  learningLanguage: LearningLanguage,
  currentSourceId?: string,
  currentSentenceIndex?: number,
) => {
  const params = new URLSearchParams({ learning_language: learningLanguage });
  if (currentSourceId?.trim()) {
    params.set("current_source_id", currentSourceId.trim());
  }
  if (
    typeof currentSentenceIndex === "number" &&
    Number.isFinite(currentSentenceIndex) &&
    currentSentenceIndex >= 0
  ) {
    params.set(
      "current_sentence_index",
      String(Math.floor(currentSentenceIndex)),
    );
  }
  const queryString = params.toString();
  const query = queryString ? `?${queryString}` : "";
  return apiDelete(
    `/api/vocabulary/logs/${logId}${query}`,
  ) as Promise<DeleteVocabularyLookupResponse>;
};

export interface VocabularyLookupLogItem {
  id: number;
  word: string;
  source_type: string;
  source_id?: string | null;
  context_sentence?: string | null;
  created_at: string;
  lookup_count?: number;
  first_looked_up_at?: string;
  last_looked_up_at?: string;
  is_mastered?: boolean;
}

export const getVocabularyLookupLogs = async (
  learningLanguage: LearningLanguage,
  sourceId?: string,
  limit: number = 100,
  offset: number = 0,
  scope: "unit" | "current_book" = "unit",
) => {
  const params = new URLSearchParams({
    learning_language: learningLanguage,
    limit: String(limit),
    offset: String(Math.max(0, Math.floor(offset))),
  });
  if (sourceId && sourceId.trim()) {
    params.set("source_id", sourceId.trim());
  }
  if (scope !== "unit") {
    params.set("scope", scope);
  }
  return apiGet(`/api/vocabulary/logs?${params.toString()}`) as Promise<
    VocabularyLookupLogItem[]
  >;
};
