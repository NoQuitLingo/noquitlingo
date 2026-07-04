import { apiGet, apiPost } from "../api/auth";
import type { DesktopSettingsSnapshot } from "./desktopBridge";

export type ContentReviewType = "reading_chapter" | "podcast_episode";
export type ContentReviewEntityId = number | string;

export type ContentReviewSignalUpsert = {
  signal_type: "reading_review_token" | "podcast_unclear_sentence" | string;
  signal_key: string;
  sentence_index: number;
  sentence_text: string;
  signal_text?: string | null;
  start_time_seconds?: number | null;
  end_time_seconds?: number | null;
  mark_count?: number;
  review_fail_count?: number;
  metadata?: Record<string, unknown>;
};

export type ContentReviewQueueItem = {
  id: ContentReviewEntityId;
  user_id?: string;
  review_type?: ContentReviewType;
  source_type?: string;
  content_scope_id: string;
  title: string;
  subtitle?: string | null;
  status?: "active" | "archived";
  current_stage: number;
  next_due_at: string;
  last_reviewed_at?: string | null;
  created_at?: string;
  updated_at?: string;
  metadata?: Record<string, unknown>;
  metadata_json?: Record<string, unknown>;
};

export type ContentReviewQueueResponse = {
  items: ContentReviewQueueItem[];
  due_count: number;
  total_count: number;
};

export type ContentReviewSessionStartResponse = {
  review_session_id: ContentReviewEntityId;
  item?: ContentReviewQueueItem;
  resumed?: boolean;
  progress_state?: Record<string, unknown> | null;
};

export type ContentReviewSessionResultResponse = {
  review_item_id: ContentReviewEntityId;
  review_session_id: ContentReviewEntityId;
  status: "completed" | "abandoned" | "interrupted" | "error";
  result_stage?: number | null;
  result_next_due_at?: string | null;
  signal_count: number;
  result_summary: Record<string, unknown>;
};

export type ContentReviewCompleteRequest = {
  itemId: ContentReviewEntityId;
  reviewSessionId: ContentReviewEntityId;
  signalCount?: number;
  signals?: ContentReviewSignalUpsert[];
  resultSummary?: Record<string, unknown>;
};

export type ContentReviewAbandonRequest = {
  itemId: ContentReviewEntityId;
  reviewSessionId: ContentReviewEntityId;
  resultSummary?: Record<string, unknown>;
};

export async function shouldUseDesktopLocalContentReview(
  settings?: DesktopSettingsSnapshot | null,
): Promise<boolean> {
  void settings;
  return false;
}

const reviewTypeToRemoteQueuePath = (reviewType: ContentReviewType) =>
  reviewType === "podcast_episode"
    ? "/api/content-review/podcast/queue"
    : "/api/content-review/reading/queue";

const endpointId = (id: ContentReviewEntityId) =>
  encodeURIComponent(String(id));

export async function getContentReviewQueue(
  reviewType: ContentReviewType,
  limit = 20,
  settings?: DesktopSettingsSnapshot | null,
): Promise<ContentReviewQueueResponse> {
  void settings;
  const boundedLimit = Math.min(100, Math.max(1, Math.floor(limit)));

  const params = new URLSearchParams({ limit: String(boundedLimit) });
  return apiGet(
    `${reviewTypeToRemoteQueuePath(reviewType)}?${params.toString()}`,
  ) as Promise<ContentReviewQueueResponse>;
}

export async function startContentReviewSession(
  itemId: ContentReviewEntityId,
  settings?: DesktopSettingsSnapshot | null,
): Promise<ContentReviewSessionStartResponse | null> {
  void settings;

  return apiPost(
    `/api/content-review/items/${endpointId(itemId)}/sessions`,
    {},
  ) as Promise<ContentReviewSessionStartResponse>;
}

export async function completeContentReviewSession(
  request: ContentReviewCompleteRequest,
  settings?: DesktopSettingsSnapshot | null,
): Promise<ContentReviewSessionResultResponse> {
  void settings;

  return apiPost(
    `/api/content-review/items/${endpointId(request.itemId)}/complete`,
    {
      review_session_id: request.reviewSessionId,
      signal_count: request.signalCount,
      signals: request.signals,
      result_summary: request.resultSummary,
    },
  ) as Promise<ContentReviewSessionResultResponse>;
}

export async function abandonContentReviewSession(
  request: ContentReviewAbandonRequest,
  settings?: DesktopSettingsSnapshot | null,
): Promise<ContentReviewSessionResultResponse> {
  void settings;

  return apiPost(
    `/api/content-review/items/${endpointId(request.itemId)}/abandon`,
    {
      review_session_id: request.reviewSessionId,
      result_summary: request.resultSummary,
    },
  ) as Promise<ContentReviewSessionResultResponse>;
}
