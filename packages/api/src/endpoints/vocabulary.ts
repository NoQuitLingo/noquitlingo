import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
  identifyLexicalItem,
  resolveLanguageContext,
  type LearningLanguage,
} from "@noquitlingo/language-core";
import { ApiError, apiGet, apiPost, authService } from "../auth";
import { publishApiMutation } from "../apiMutations";
import type { components } from "../schema";
import { createUsageIdempotencyKey } from "../usageErrors";
import {
  getLocalLearningAccess,
  type LocalLearningSaved,
} from "./local-learning";

export interface VocabularyLogRequest {
  /** Reuse for an explicit retry of a direct POST. Local evidence owns its UUID. */
  operation_id?: string;
  learning_language: LearningLanguage;
  content_language?: string | null;
  item_type: "word" | "phrase";
  word: string;
  source_type?: string;
  source_id?: string;
  content_revision?: string;
  context_sentence?: string;
  sentence_index?: number;
  source_title?: string;
  chapter_title?: string;
}

export type VocabularyLogWriteResponse =
  components["schemas"]["VocabularyLogWriteResponse"];
export type VocabularyContext = components["schemas"]["VocabularyContext"];

export interface VocabularyContextQueryOptions {
  learningLanguage: LearningLanguage;
  limit?: number;
  excludeSentence?: string;
  sourceType?: string;
  sourceId?: string | null;
  scope?: "all" | "current_book";
}

export function isValidVocabularyLookup(
  input: Pick<
    VocabularyLogRequest,
    "learning_language" | "content_language" | "item_type" | "word"
  >,
): boolean {
  const { learning_language, content_language, item_type, word } = input;
  if (
    !isLearningLanguage(learning_language) ||
    typeof word !== "string" ||
    !word ||
    [...word].length > 2048 ||
    (content_language != null &&
      (typeof content_language !== "string" ||
        !content_language ||
        content_language.length > 64))
  )
    return false;
  const context = resolveLanguageContext({
    contentLanguage: content_language,
    defaultLanguage: learning_language,
  });
  if (
    context.learningLanguage !== learning_language ||
    (content_language != null &&
      content_language !== "und" &&
      context.contentLanguage === "und")
  )
    return false;
  try {
    return identifyLexicalItem(word, learning_language).itemType === item_type;
  } catch {
    return false;
  }
}

async function contexts(
  path: "contexts" | "usages",
  word: string,
  options: VocabularyContextQueryOptions,
): Promise<VocabularyContext[]> {
  const { learningLanguage } = options;
  if (!isLearningLanguage(learningLanguage))
    throw new ApiError(422, "learning_language_invalid");
  const expected = identifyLexicalItem(word, learningLanguage);
  const params = new URLSearchParams({
    word,
    learning_language: learningLanguage,
    item_type: expected.itemType,
  });
  if (options.limit && options.limit > 0)
    params.set("limit", String(options.limit));
  if (options.excludeSentence?.trim())
    params.set("exclude_sentence", options.excludeSentence.trim());
  if (options.sourceType?.trim())
    params.set("source_type", options.sourceType.trim());
  if (options.sourceId?.trim())
    params.set("source_id", options.sourceId.trim());
  if (options.scope) params.set("scope", options.scope);
  const current = authService.captureRuntimeGuard();
  const rows = await apiGet<VocabularyContext[]>(
    `/api/vocabulary/${path}?${params}`,
  );
  if (
    !current() ||
    !Array.isArray(rows) ||
    rows.some(
      (row) =>
        row.learning_language !== learningLanguage ||
        row.item_type !== expected.itemType ||
        row.canonical_text !== expected.canonicalText ||
        typeof row.context_sentence !== "string",
    )
  )
    throw new ApiError(502, "vocabulary_context_invalid");
  return rows;
}

export interface VocabularyListResponse {
  words: string[];
}

export const vocabularyApi = {
  async logLookup(
    data: VocabularyLogRequest,
  ): Promise<VocabularyLogWriteResponse | LocalLearningSaved> {
    if (!isValidVocabularyLookup(data))
      throw new ApiError(422, "learning_lookup_invalid");
    const local = getLocalLearningAccess();
    const { content_revision, operation_id, ...value } = data;
    if (
      content_revision != null &&
      (typeof content_revision !== "string" ||
        !content_revision ||
        content_revision.length > 256)
    )
      throw new ApiError(422, "learning_lookup_invalid");
    const {
      source_type,
      source_id,
      sentence_index,
      context_sentence,
      learning_language,
      item_type,
    } = value;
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
        { content_revision: content_revision ?? "", learning_language },
      );
    }
    const operationId = operation_id ?? createUsageIdempotencyKey();
    if (!/^[a-zA-Z0-9:_-]{1,200}$/.test(operationId))
      throw new ApiError(422, "learning_lookup_invalid");
    const current = authService.captureRuntimeGuard();
    const scope = authService.getSessionScope();
    const { canonicalText } = identifyLexicalItem(
      value.word,
      learning_language,
    );
    const result = await apiPost<VocabularyLogWriteResponse>(
      "/api/vocabulary/log",
      {
        ...value,
        operation_id: operationId,
        ...(content_revision ? { content_revision } : {}),
        source_type: source_type ?? "sentence_study",
      },
      { mutationNotification: "none" },
    );
    if (
      !current() ||
      !result ||
      result.operation_id !== operationId ||
      result.learning_language !== learning_language ||
      result.item_type !== item_type ||
      result.canonical_text !== canonicalText ||
      !Number.isSafeInteger(result.id) ||
      result.id < 1 ||
      !Number.isSafeInteger(result.lookup_count) ||
      result.lookup_count < 1 ||
      !["logged", "repeat_recorded", "duplicate_skipped"].includes(
        result.status,
      ) ||
      !Number.isFinite(Date.parse(result.first_looked_up_at)) ||
      !Number.isFinite(Date.parse(result.last_looked_up_at))
    )
      throw new ApiError(502, "learning_lookup_receipt_invalid");
    publishApiMutation(scope, "POST", "/api/vocabulary/log");
    return result;
  },

  getContexts(word: string, options: VocabularyContextQueryOptions) {
    return contexts("contexts", word, options);
  },

  getUsages(word: string, options: VocabularyContextQueryOptions) {
    return contexts("usages", word, options);
  },

  async getVocabularyList(
    code: string,
    range?: [number, number],
    learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
  ): Promise<VocabularyListResponse> {
    if (!isLearningLanguage(learningLanguage))
      throw new ApiError(422, "learning_language_invalid");
    const params = new URLSearchParams({
      code,
      learning_language: learningLanguage,
    });
    if (range) {
      params.set("min", String(range[0]));
      params.set("max", String(range[1]));
    }
    try {
      return await apiGet(`/api/vocabulary/list?${params}`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404)
        return { words: [] };
      throw error;
    }
  },
};
