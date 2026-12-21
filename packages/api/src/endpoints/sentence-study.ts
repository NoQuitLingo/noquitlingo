import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
  resolveLanguageContext,
  type LearningLanguage,
} from "@lumoralingo/language-core";
import { apiGet, apiPost, ApiError, authService } from "../auth";
import { publishApiMutation } from "../apiMutations";
import type { components } from "../schema";
import {
  getLocalLearningAccess,
  isReadingTargetId,
  type LocalLearningSaved,
} from "./local-learning";

export type SentenceSimplifyInput = Omit<
  components["schemas"]["SimplifyRequest"],
  "cache_only"
> & { cache_only?: boolean };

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
    learning_language: LearningLanguage;
    content_revision?: string;
  };

export interface StudyLearningRecorded {
  status: string;
  learning_language: LearningLanguage;
  progress?: components["schemas"]["StudyProgressResponse"];
  /** First deterministic enrolled target when this record enrolls several. */
  review_item_id?: string | null;
}

export type SentenceReviewEvidenceResponse =
  components["schemas"]["SentenceReviewEvidenceResponse"] & {
    learning_language: LearningLanguage;
  };

export interface SentenceReviewEvidenceInput {
  learning_language: LearningLanguage;
  content_language?: string | null;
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

function assertStudyLanguage({
  learning_language,
  content_language,
}: StudyLearningInput | SentenceReviewEvidenceInput) {
  if (!isLearningLanguage(learning_language))
    throw new ApiError(422, "learning_language_invalid");
  if (content_language == null) return;
  const context = resolveLanguageContext({
    contentLanguage: content_language,
    defaultLanguage: learning_language,
  });
  if (
    context.learningLanguage !== learning_language ||
    (context.contentLanguage === "und" &&
      content_language.toLowerCase() !== "und")
  )
    throw new ApiError(422, "learning_language_invalid");
}

async function writeStudy<T extends { learning_language: LearningLanguage }>(
  path: string,
  value: { learning_language: LearningLanguage },
  valid: (result: T) => boolean,
): Promise<T> {
  const current = authService.captureRuntimeGuard();
  const scope = authService.getSessionScope();
  const result = await apiPost<T>(path, value, {
    mutationNotification: "none",
  });
  if (
    !current() ||
    result?.learning_language !== value.learning_language ||
    !valid(result)
  )
    throw new ApiError(502, "learning_record_response_invalid");
  publishApiMutation(scope, "POST", path);
  return result;
}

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
  async getProgress(
    sourceId: string,
    learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
  ) {
    if (!isLearningLanguage(learningLanguage))
      throw new ApiError(422, "learning_language_invalid");
    const local = getLocalLearningAccess();
    if (local)
      return local.read<components["schemas"]["StudyProgressResponse"]>({
        type: "study.progress",
        sourceId,
        learningLanguage,
      });
    return apiGet(
      `/api/sentence-study/${encodeURIComponent(sourceId)}/progress?learning_language=${learningLanguage}`,
    );
  },

  // Record learning result
  async recordLearning(
    data: StudyLearningInput,
  ): Promise<StudyLearningRecorded | LocalLearningSaved> {
    assertStudyLanguage(data);
    const { content_revision, ...value } = data;
    const local = getLocalLearningAccess();
    if (!local)
      return writeStudy<StudyLearningRecorded>(
        "/api/sentence-study/record",
        value,
        (result) =>
          result.status === "ok" &&
          result.progress?.source_id === value.source_id &&
          (result.review_item_id == null ||
            isReadingTargetId(result.review_item_id)),
      );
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
      {
        content_revision: content_revision ?? "",
        learning_language: data.learning_language,
      },
    );
  },

  async recordReviewEvidence(
    data: SentenceReviewEvidenceInput,
  ): Promise<SentenceReviewEvidenceResponse | LocalLearningSaved> {
    assertStudyLanguage(data);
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
        {
          content_revision: content_revision ?? "",
          learning_language: data.learning_language,
        },
      ) ??
      writeStudy<SentenceReviewEvidenceResponse>(
        "/api/sentence-study/review-evidence",
        value,
        (result) =>
          isReadingTargetId(result.id) &&
          Number.isFinite(Date.parse(result.due_at)),
      )
    );
  },

  // Get completed session highlights
  async getStudyHighlights(
    sourceId: string,
    totalSentences: number,
    options?: Pick<RequestInit, "signal"> & {
      learningLanguage?: LearningLanguage;
    },
  ): Promise<components["schemas"]["StudyHighlightsResponse"]> {
    const { learningLanguage = DEFAULT_LEARNING_LANGUAGE } = options ?? {};
    if (!isLearningLanguage(learningLanguage))
      throw new ApiError(422, "learning_language_invalid");
    const local = getLocalLearningAccess();
    if (local)
      return local.read(
        {
          type: "study.highlights",
          sourceId,
          total: totalSentences,
          learningLanguage,
        },
        options?.signal ?? undefined,
      );
    return apiGet(
      `/api/sentence-study/${encodeURIComponent(sourceId)}/study-highlights?total_sentences=${totalSentences}&learning_language=${learningLanguage}`,
      { signal: options?.signal, cache: "no-store" },
    );
  },

  // Detect collocations
  async detectCollocations(sentence: string) {
    try {
      return await apiPost("/api/sentence-study/detect-collocations", {
        learning_language: "en",
        sentence,
      });
    } catch {
      return { collocations: [] };
    }
  },

  // Detect collocations for multiple sentences at once (batch)
  async detectCollocationsBatch(
    sentences: string[],
    options?: CollocationRequestOptions & { cacheOnly?: boolean },
  ): Promise<CollocationBatchResponse> {
    const data = {
      sentences,
      learning_language: "en",
      allow_partial_results: true,
      ...(options?.cacheOnly && { cache_only: true }),
    };
    if (options) {
      return await apiPost(
        "/api/sentence-study/detect-collocations-batch",
        data,
        { signal: options.signal },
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
      learning_language: "en",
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
