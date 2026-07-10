export const normalizeInitialReadingBookId = (
  value?: string | string[] | null,
) => {
  if (Array.isArray(value)) {
    return value[0] || null;
  }
  return value || null;
};

export const buildReadingArticleRoute = (
  sourceId: string,
  sourceTitle?: string | null,
) => {
  const path = `/reading/${encodeURIComponent(sourceId)}`;
  const normalizedTitle = sourceTitle?.trim();
  if (!normalizedTitle) return path;
  return `${path}?source_title=${encodeURIComponent(normalizedTitle)}`;
};

export interface ReadingContentReviewRouteItem {
  id: string | number;
  content_scope_id: string;
}

export const buildReadingContentReviewRoute = (
  item: ReadingContentReviewRouteItem,
) => {
  const params = new URLSearchParams({
    review_item_id: String(item.id),
    review_mode: "content_review",
  });
  return `${buildReadingArticleRoute(item.content_scope_id)}?${params.toString()}`;
};

export const getNextReadingContentReviewRoute = (
  items: ReadingContentReviewRouteItem[],
  currentItemId: string | number,
  fallbackRoute: string,
) => {
  const currentKey = String(currentItemId);
  const nextItem = items.find(
    (item) => String(item.id) !== currentKey && item.content_scope_id,
  );
  return nextItem ? buildReadingContentReviewRoute(nextItem) : fallbackRoute;
};
