import {
  DEFAULT_LEARNING_LANGUAGE,
  type LearningLanguage,
} from "@noquitlingo/language-core";
import { runWithRequestDeadline, type components } from "@noquitlingo/api";
import { CacheReadError, cacheReadErrorForStatus } from "../clientCache/errors";

export type SentenceStudyHighlights = Omit<
  components["schemas"]["StudyHighlightsResponse"],
  "unclear_sentences"
> & {
  unclear_sentences: components["schemas"]["UnclearSentenceInfo"][];
};
export type StudyHighlightsLoader = (
  sourceId: string,
  totalSentences: number,
  options: { signal: AbortSignal; learningLanguage: LearningLanguage },
) => Promise<unknown>;

/** Live, per-record results. Progress uses a different distinct-sentence count;
 * neither its counters nor an empty fallback can stand in for this response. */
export async function readSentenceStudyHighlights(
  load: StudyHighlightsLoader,
  sourceId: string,
  totalSentences: number,
  signal: AbortSignal,
  learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
): Promise<SentenceStudyHighlights> {
  try {
    return await runWithRequestDeadline(
      async (activeSignal) => {
        const value = await load(sourceId, totalSentences, {
          signal: activeSignal,
          learningLanguage,
        });
        if (activeSignal.aborted) throw new CacheReadError("obsolete");
        if (!value || typeof value !== "object")
          throw new CacheReadError("invalid-response");
        const raw = value as Record<string, unknown>;
        const isStrings = (items: unknown): items is string[] =>
          Array.isArray(items) &&
          items.every((item) => typeof item === "string");
        const unclear = raw.unclear_sentences;
        if (
          raw.source_id !== sourceId ||
          raw.learning_language !== learningLanguage ||
          !isStrings(raw.word_clicks) ||
          !isStrings(raw.phrase_clicks) ||
          !Number.isSafeInteger(raw.studied_count) ||
          (raw.studied_count as number) < 0 ||
          !Number.isSafeInteger(raw.clear_count) ||
          (raw.clear_count as number) < 0 ||
          typeof raw.is_complete !== "boolean" ||
          !Array.isArray(unclear) ||
          !unclear.every(
            (item) =>
              item &&
              typeof item === "object" &&
              Number.isSafeInteger(item.sentence_index) &&
              item.sentence_index >= 0 &&
              (item.unclear_choice == null ||
                typeof item.unclear_choice === "string") &&
              Number.isSafeInteger(item.max_simplify_stage) &&
              item.max_simplify_stage >= 0,
          ) ||
          (raw.clear_count as number) + unclear.length !== raw.studied_count
        )
          throw new CacheReadError("invalid-response");
        return {
          source_id: sourceId,
          learning_language: learningLanguage,
          word_clicks: raw.word_clicks,
          phrase_clicks: raw.phrase_clicks,
          unclear_sentences: unclear,
          studied_count: raw.studied_count as number,
          clear_count: raw.clear_count as number,
          is_complete: raw.is_complete,
        };
      },
      15_000,
      signal,
    );
  } catch (error) {
    if (signal.aborted) throw new CacheReadError("obsolete");
    if (error instanceof CacheReadError) throw error;
    const status = (error as { status?: unknown } | null)?.status;
    throw typeof status === "number"
      ? cacheReadErrorForStatus(status)
      : new CacheReadError("unavailable");
  }
}
