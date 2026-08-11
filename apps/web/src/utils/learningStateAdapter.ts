import { apiDelete, apiGet, apiPost } from "../api/auth";
import { setLexicalMastery as requestLexicalMastery } from "../api/client";

type RuntimeSettingsSnapshot = Record<string, unknown> & {
  desktopRuntimeMode?: string;
};

export type UnfamiliarItemType = "all" | "word" | "phrase";
export type UnfamiliarSortType = "recent" | "count";

export interface VocabularyLogRequest {
  word: string;
  source_type?: string;
  source_id?: string | null;
  context_sentence?: string | null;
  source_title?: string | null;
  chapter_title?: string | null;
  sentence_index?: number;
  clientMutationId?: string;
}

export interface VocabularyLookupLogItem {
  id: number;
  word: string;
  source_type: string;
  source_id?: string | null;
  context_sentence?: string | null;
  sentence_index?: number | null;
  created_at: string;
  is_mastered?: boolean;
}

export interface VocabularyDeleteResponse {
  status: string;
  deleted_log_id: number;
  review_item_updated: boolean;
  review_item_deleted: boolean;
}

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
  next_due_at?: string | null;
  review_count: number;
  sample_contexts: UnfamiliarItemContext[];
}

export interface UnfamiliarItemsResponse {
  items: UnfamiliarItem[];
  total: number;
  limit: number;
  offset: number;
}

export interface ReviewQueueItem {
  id: number;
  source_id: string;
  sentence_index: number;
  sentence_text: string;
  highlighted_items?: string[];
  difficulty_type: string;
  due_at: string;
  enrolled_at: string;
  is_first_review: boolean;
}

export interface ReviewQueueResponse {
  items: ReviewQueueItem[];
  count: number;
}


export interface LexicalMasteryRequest {
  text: string;
  mastered: boolean;
}

export async function shouldUseDesktopLocalLearning(
  settings?: RuntimeSettingsSnapshot | null,
): Promise<boolean> {
  void settings;
  return false;
}

export async function logVocabularyLookup(
  payload: VocabularyLogRequest,
  settings?: RuntimeSettingsSnapshot | null,
): Promise<{ status: string; id?: number }> {
  void settings;
  return apiPost("/api/vocabulary/log", {
    source_type: "sentence_study",
    ...payload,
  }) as Promise<{ status: string; id?: number }>;
}

export async function getVocabularyLookupLogs(
  sourceId?: string,
  limit = 100,
  offset = 0,
  settings?: RuntimeSettingsSnapshot | null,
): Promise<VocabularyLookupLogItem[]> {
  void settings;

  const params = new URLSearchParams({
    limit: String(limit),
    offset: String(Math.max(0, Math.floor(offset))),
  });
  if (sourceId?.trim()) {
    params.set("source_id", sourceId.trim());
  }
  return apiGet(`/api/vocabulary/logs?${params.toString()}`) as Promise<
    VocabularyLookupLogItem[]
  >;
}

export async function deleteVocabularyLookup(
  logId: number,
  settings?: RuntimeSettingsSnapshot | null,
): Promise<VocabularyDeleteResponse> {
  void settings;
  return apiDelete(
    `/api/vocabulary/logs/${logId}`,
  ) as Promise<VocabularyDeleteResponse>;
}

export async function setLexicalMastery(
  payload: LexicalMasteryRequest,
  settings?: RuntimeSettingsSnapshot | null,
): Promise<unknown> {
  void settings;
  return requestLexicalMastery(payload);
}

export async function getUnfamiliarItems(
  type: UnfamiliarItemType = "all",
  sort: UnfamiliarSortType = "recent",
  limit = 100,
  offset = 0,
  query?: string,
  settings?: RuntimeSettingsSnapshot | null,
): Promise<UnfamiliarItemsResponse> {
  void settings;

  const params = new URLSearchParams({
    item_type: type,
    sort,
    limit: String(limit),
    offset: String(offset),
  });
  const normalizedQuery = query?.trim() ?? "";
  if (normalizedQuery) {
    params.set("q", normalizedQuery);
  }
  return apiGet(
    `/api/vocabulary/unfamiliar-items?${params.toString()}`,
  ) as Promise<UnfamiliarItemsResponse>;
}

export async function getReviewQueue(
  limit = 20,
  settings?: RuntimeSettingsSnapshot | null,
): Promise<ReviewQueueResponse> {
  void settings;
  return apiGet(`/api/review/queue?limit=${limit}`) as Promise<ReviewQueueResponse>;
}
