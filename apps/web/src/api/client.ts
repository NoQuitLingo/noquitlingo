import {
  lexicalMasteryApi,
  type LexicalMasteryResponse,
  type SetLexicalMasteryRequest,
} from "@lumoralingo/api";

import { apiDelete, apiGet } from "./auth";

export { apiPost, apiPut } from "./auth";

export const setLexicalMastery = (
  payload: SetLexicalMasteryRequest,
): Promise<LexicalMasteryResponse> => lexicalMasteryApi.set(payload);

// Vocabulary
export interface GetWordContextsOptions {
  limit?: number;
  excludeSentence?: string;
  sourceType?: string;
  sourceId?: string | null;
  scope?: "all" | "current_book";
}

export interface VocabularyContextItem {
  id?: number;
  source_type: string;
  source_id?: string | null;
  source_title?: string | null;
  chapter_title?: string | null;
  source_label?: string | null;
  context_sentence: string;
  created_at: string;
  word: string;
}

export const getWordContexts = async (
  word: string,
  options: GetWordContextsOptions = {},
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
  return apiGet(`/api/vocabulary/contexts?${params.toString()}`) as Promise<
    VocabularyContextItem[]
  >;
};

export const getWordUsages = async (
  word: string,
  options: GetWordContextsOptions = {},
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
  return apiGet(`/api/vocabulary/usages?${params.toString()}`) as Promise<
    VocabularyContextItem[]
  >;
};

export interface DeleteVocabularyLookupResponse {
  status: string;
  deleted_log_id: number;
  review_item_updated: boolean;
  review_item_deleted: boolean;
}

export const deleteVocabularyLookup = async (
  logId: number,
  currentSourceId?: string,
  currentSentenceIndex?: number,
) => {
  const params = new URLSearchParams();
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
  sourceId?: string,
  limit: number = 100,
  offset: number = 0,
  scope: "unit" | "current_book" = "unit",
) => {
  const params = new URLSearchParams({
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
