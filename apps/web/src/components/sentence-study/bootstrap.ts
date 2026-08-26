import { parseEpubItemIdFromSourceId } from "../../utils/epubSourceId";

interface SentenceStudyBootstrapTarget {
  sourceId: string | null;
  preferredBookId: string | null;
  sentenceIndex: number | null;
}

const parseSentenceIndex = (value: string | null): number | null => {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  if (Number.isNaN(parsed)) return null;
  return parsed;
};

export const resolveSentenceStudyBootstrapTarget = (
  search: string,
): SentenceStudyBootstrapTarget => {
  const params = new URLSearchParams(search);
  const sourceId = params.get("source_id")?.trim() || null;

  if (sourceId) {
    return {
      sourceId,
      preferredBookId: parseEpubItemIdFromSourceId(sourceId),
      sentenceIndex: parseSentenceIndex(params.get("sentence")),
    };
  }

  const bookId = params.get("book_id")?.trim() || null;
  return {
    sourceId: null,
    preferredBookId: bookId,
    sentenceIndex: parseSentenceIndex(params.get("sentence")),
  };
};
