interface ReadingBootstrapTarget {
  sourceId: string | null;
  preferredBookId: string | null;
  reviewMode: "content_review" | null;
  reviewItemId: number | null;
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

export const resolveReadingBootstrapTarget = (
  search: string,
): ReadingBootstrapTarget => {
  const params = new URLSearchParams(search);
  const sourceId = params.get("source_id")?.trim() || null;
  const reviewMode =
    params.get("review_mode") === "content_review" ? "content_review" : null;
  const reviewItemIdRaw = params.get("review_item_id");
  const parsedReviewItemId = reviewItemIdRaw ? Number(reviewItemIdRaw) : null;
  const reviewItemId =
    parsedReviewItemId !== null && Number.isFinite(parsedReviewItemId)
      ? parsedReviewItemId
      : null;

  if (sourceId) {
    return {
      sourceId,
      preferredBookId: parseEpubItemIdFromSourceId(sourceId),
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
