interface ReadingBootstrapTarget {
  sourceId: string | null;
  preferredBookId: string | null;
}

const parseEpubItemIdFromSourceId = (sourceId: string): string | null => {
  const trimmed = sourceId.trim();
  if (!trimmed.startsWith("epub:")) return null;
  const segments = trimmed.split(":");
  if (segments.length < 3) return null;
  const itemId = segments[1]?.trim();
  return itemId ? itemId : null;
};

export const resolveReadingBootstrapTarget = (
  search: string,
): ReadingBootstrapTarget => {
  const params = new URLSearchParams(search);
  const sourceId = params.get("source_id")?.trim() || null;

  if (sourceId) {
    return {
      sourceId,
      preferredBookId: parseEpubItemIdFromSourceId(sourceId),
    };
  }

  const bookId = params.get("book_id")?.trim() || null;
  return {
    sourceId: null,
    preferredBookId: bookId,
  };
};
