interface SentenceStudyBootstrapTarget {
  sourceId: string | null;
  preferredBookId: string | null;
  sentenceIndex: number | null;
}

const parseEpubItemIdFromSourceId = (sourceId: string): string | null => {
  const trimmed = sourceId.trim();
  if (!trimmed.startsWith("epub:")) return null;
  const segments = trimmed.split(":");
  if (segments.length < 3) return null;
  const itemId = segments[1]?.trim();
  if (!itemId) return null;
  return itemId.endsWith("@u2") ? itemId.slice(0, -"@u2".length) : itemId;
};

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
