import { parseEpubItemIdFromSourceId } from "../../utils/epubSourceId";

interface ReadingBootstrapTarget {
  sourceId: string | null;
  preferredBookId: string | null;
  reviewMode: "content_review" | null;
  reviewItemId: string | null;
}

export const resolveReadingBootstrapTarget = (
  search: string,
): ReadingBootstrapTarget => {
  const params = new URLSearchParams(search);
  const sourceId = params.get("source_id")?.trim() || null;
  const reviewMode =
    params.get("review_mode") === "content_review" ? "content_review" : null;
  const reviewItemId = params.get("review_item_id")?.trim() || null;

  if (sourceId) {
    const preferredBookId = parseEpubItemIdFromSourceId(sourceId);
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
