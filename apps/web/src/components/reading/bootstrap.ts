interface ReadingBootstrapTarget {
  sourceId: string | null;
  preferredBookId: string | null;
  reviewMode: "content_review" | null;
  reviewItemId: string | null;
}

const parseReadingItemIdFromSourceId = (sourceId: string): string | null => {
  const trimmed = sourceId.trim();
  if (!trimmed.startsWith("epub:")) {
    return null;
  }
  const segments = trimmed.split(":");
  if (segments.length < 3) return null;
  const itemId = segments[1]?.trim();
  if (!itemId) return null;
  return trimmed.startsWith("epub:") && itemId.endsWith("@u2")
    ? itemId.slice(0, -"@u2".length)
    : itemId;
};

export const resolveReadingBootstrapTarget = (
  search: string,
): ReadingBootstrapTarget => {
  const params = new URLSearchParams(search);
  const sourceId = params.get("source_id")?.trim() || null;
  const reviewMode =
    params.get("review_mode") === "content_review" ? "content_review" : null;
  const reviewItemId = params.get("review_item_id")?.trim() || null;

  if (sourceId) {
    const preferredBookId = parseReadingItemIdFromSourceId(sourceId);
    if (!preferredBookId) {
      return {
        sourceId: null,
        preferredBookId: null,
        reviewMode,
        reviewItemId,
      };
    }
    return {
      sourceId,
      preferredBookId,
      reviewMode,
      reviewItemId,
    };
  }

  const bookId = params.get("book_id")?.trim() || null;
  return {
    sourceId: null,
    preferredBookId: bookId,
    reviewMode,
    reviewItemId,
  };
};
