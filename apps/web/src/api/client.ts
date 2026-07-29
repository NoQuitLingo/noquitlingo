import {
  LEGACY_ACCESS_TOKEN_KEY,
  readAccountRegistry,
} from "../auth/accountProfiles";
import {
  apiDelete,
  apiGet,
  apiPost as authApiPost,
  apiPut as authApiPut,
  getAuthBaseUrl,
} from "./auth";

export const apiPost = async (...args: Parameters<typeof authApiPost>) => {
  const response = await authApiPost(...args);
  if (args[0] === "/api/vocabulary/log") {
    invalidateUnfamiliarItemsCache();
  }
  if (args[0] === "/api/review/create") {
    invalidateUnfamiliarItemsCache();
  }
  if (args[0] === "/api/proficiency/sweep") {
    invalidateUnfamiliarItemsCache();
  }
  return response;
};

export const apiPut = async (...args: Parameters<typeof authApiPut>) => {
  const response = await authApiPut(...args);
  if (args[0] === "/api/proficiency/word") {
    invalidateUnfamiliarItemsCache();
  }
  return response;
};

export const explainInContext = async (word: string, sentence: string) => {
  const response = await apiPost("/api/dictionary/context", { word, sentence });
  invalidateUnfamiliarItemsCache();
  return response;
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
  const response = (await apiDelete(
    `/api/vocabulary/logs/${logId}${query}`,
  )) as DeleteVocabularyLookupResponse;
  invalidateUnfamiliarItemsCache();
  return response;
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

const UNFAMILIAR_ITEMS_CACHE_TTL_MS = 60 * 1000;
const UNFAMILIAR_ITEMS_CACHE_MAX_ENTRIES = 20;
const unfamiliarItemsCache = new Map<
  string,
  { timestamp: number; data: UnfamiliarItemsResponse }
>();
const unfamiliarItemsInFlight = new Map<
  string,
  Promise<UnfamiliarItemsResponse>
>();
let unfamiliarItemsCacheGeneration = 0;

function getBrowserStorage(): Storage | null {
  try {
    if (typeof window === "undefined") {
      return null;
    }
    return window.localStorage;
  } catch {
    return null;
  }
}

function fingerprintCacheScopeValue(value: string): string {
  if (!value) {
    return "";
  }
  let hash = 0;
  for (let index = 0; index < value.length; index += 1) {
    hash = (hash * 31 + value.charCodeAt(index)) | 0;
  }
  return String(hash);
}

function getUnfamiliarItemsCacheScope(): string {
  const authBackendOrigin = getAuthBaseUrl();
  const storage = getBrowserStorage();
  if (!storage) {
    return [authBackendOrigin, "", ""].join("|");
  }

  try {
    const registry = readAccountRegistry(storage);
    const activeAccountId = registry.activeAccountId || "";
    const activeAccountBackendOrigin =
      registry.accounts.find((account) => account.id === activeAccountId)
        ?.backendBaseUrl || "";
    const activeAccountToken = activeAccountId
      ? registry.tokensByAccountId[activeAccountId]?.accessToken || ""
      : "";
    const legacyToken = storage.getItem(LEGACY_ACCESS_TOKEN_KEY) || "";
    const tokenScope = fingerprintCacheScopeValue(
      activeAccountId ? activeAccountToken : legacyToken,
    );

    return [
      activeAccountBackendOrigin || authBackendOrigin,
      activeAccountId,
      tokenScope,
    ].join("|");
  } catch {
    return [authBackendOrigin, "", ""].join("|");
  }
}

export function invalidateUnfamiliarItemsCache() {
  unfamiliarItemsCacheGeneration += 1;
  unfamiliarItemsCache.clear();
  unfamiliarItemsInFlight.clear();
}

export const getUnfamiliarItems = (
  type: UnfamiliarItemType = "all",
  sort: UnfamiliarSortType = "recent",
  limit: number = 100,
  offset: number = 0,
  query?: string,
): Promise<UnfamiliarItemsResponse> => {
  return getRemoteUnfamiliarItems(type, sort, limit, offset, query);
};

const getRemoteUnfamiliarItems = (
  type: UnfamiliarItemType,
  sort: UnfamiliarSortType,
  limit: number,
  offset: number,
  query?: string,
): Promise<UnfamiliarItemsResponse> => {
  const normalizedQuery = query?.trim() ?? "";
  const cacheKey = [
    getUnfamiliarItemsCacheScope(),
    type,
    sort,
    limit,
    offset,
    normalizedQuery,
  ].join("|");
  const now = Date.now();
  const cached = unfamiliarItemsCache.get(cacheKey);
  if (cached) {
    if (now - cached.timestamp < UNFAMILIAR_ITEMS_CACHE_TTL_MS) {
      return Promise.resolve(cached.data);
    }
    unfamiliarItemsCache.delete(cacheKey);
  }

  const inFlight = unfamiliarItemsInFlight.get(cacheKey);
  if (inFlight) {
    return inFlight;
  }

  const params = new URLSearchParams({
    item_type: type,
    sort,
    limit: String(limit),
    offset: String(offset),
  });
  if (normalizedQuery) {
    params.set("q", normalizedQuery);
  }
  const url = `/api/vocabulary/unfamiliar-items?${params.toString()}`;
  let apiGetPromise: Promise<UnfamiliarItemsResponse>;
  try {
    apiGetPromise = Promise.resolve(
      apiGet(url) as Promise<UnfamiliarItemsResponse>,
    );
  } catch (error) {
    return Promise.reject(error);
  }

  const requestGeneration = unfamiliarItemsCacheGeneration;
  let request: Promise<UnfamiliarItemsResponse>;
  request = apiGetPromise
    .then((data) => {
      if (requestGeneration !== unfamiliarItemsCacheGeneration) {
        return data;
      }

      unfamiliarItemsCache.delete(cacheKey);
      unfamiliarItemsCache.set(cacheKey, { timestamp: Date.now(), data });
      while (unfamiliarItemsCache.size > UNFAMILIAR_ITEMS_CACHE_MAX_ENTRIES) {
        const oldestKey = unfamiliarItemsCache.keys().next().value;
        if (typeof oldestKey !== "string") {
          break;
        }
        unfamiliarItemsCache.delete(oldestKey);
      }
      return data;
    })
    .finally(() => {
      if (unfamiliarItemsInFlight.get(cacheKey) === request) {
        unfamiliarItemsInFlight.delete(cacheKey);
      }
    });
  unfamiliarItemsInFlight.set(cacheKey, request);
  return request;
};
