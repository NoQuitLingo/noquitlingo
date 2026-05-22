import { apiDelete, apiGet, apiPost } from "./auth";

export const explainInContext = async (word: string, sentence: string) => {
  return apiPost("/api/dictionary/context", { word, sentence });
};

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

export const deleteVocabularyLookup = async (logId: number) => {
  return apiDelete(
    `/api/vocabulary/logs/${logId}`,
  ) as Promise<DeleteVocabularyLookupResponse>;
};

export interface VocabularyLookupLogItem {
  id: number;
  word: string;
  source_type: string;
  source_id?: string | null;
  context_sentence?: string | null;
  created_at: string;
  is_mastered?: boolean;
}

export const getVocabularyLookupLogs = async (
  sourceId?: string,
  limit: number = 100,
  offset: number = 0,
) => {
  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(Math.max(0, Math.floor(offset))),
  });
  if (sourceId && sourceId.trim()) {
    params.set("source_id", sourceId.trim());
  }
  return apiGet(`/api/vocabulary/logs?${params.toString()}`) as Promise<
    VocabularyLookupLogItem[]
  >;
};

export const getDifficultWords = async () => {
  return apiGet("/api/vocabulary/difficult-words");
};

export type UnfamiliarItemType = "all" | "word" | "phrase";
export type UnfamiliarSortType = "recent" | "count" | "difficulty";

export interface UnfamiliarItemContext {
  source_type: string;
  source_id?: string | null;
  context_sentence: string;
  seen_at: string;
}

export interface UnfamiliarItem {
  text: string;
  item_type: "word" | "phrase";
  encounter_count: number;
  last_seen_at?: string | null;
  source_types: string[];
  in_review_queue: boolean;
  next_review_at?: string | null;
  review_repetition: number;
  difficulty_score?: number | null;
  proficiency_status?: string | null;
  exposure_count: number;
  huh_count: number;
  sample_contexts: UnfamiliarItemContext[];
}

export interface UnfamiliarItemsResponse {
  items: UnfamiliarItem[];
  total: number;
  limit: number;
  offset: number;
}

export const getUnfamiliarItems = async (
  type: UnfamiliarItemType = "all",
  sort: UnfamiliarSortType = "recent",
  limit: number = 100,
  offset: number = 0,
  query?: string,
) => {
  const params = new URLSearchParams({
    item_type: type,
    sort,
    limit: String(limit),
    offset: String(offset),
  });
  if (query && query.trim()) {
    params.set("q", query.trim());
  }
  return apiGet(
    `/api/vocabulary/unfamiliar-items?${params.toString()}`,
  ) as Promise<UnfamiliarItemsResponse>;
};
