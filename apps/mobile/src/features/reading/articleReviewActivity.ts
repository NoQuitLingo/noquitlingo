import type { ReviewActivityItem } from "@lumoralingo/shared";
import { isLearningSessionId } from "@lumoralingo/api";

interface ArticleReviewSessionAuthority {
  session_id?: unknown;
  item?: {
    id?: unknown;
    source_type?: unknown;
    unit_source_id?: unknown;
  } | null;
}

export function buildArticleReviewActivityItem(
  response: ArticleReviewSessionAuthority,
  expectedItemId: number,
): ReviewActivityItem | null {
  const sessionId = response.session_id;
  const itemId = Number(response.item?.id);
  const sourceType =
    typeof response.item?.source_type === "string"
      ? response.item.source_type.trim()
      : "";
  const sourceId =
    typeof response.item?.unit_source_id === "string"
      ? response.item.unit_source_id.trim()
      : "";

  if (
    !isLearningSessionId(sessionId) ||
    !Number.isInteger(itemId) ||
    itemId !== expectedItemId ||
    !sourceType ||
    !sourceId
  ) {
    return null;
  }

  return {
    reviewKind: "article",
    reviewItemId: String(itemId),
    reviewMode: "due",
    sourceType,
    sourceId,
    reviewSessionId: String(sessionId),
  };
}
