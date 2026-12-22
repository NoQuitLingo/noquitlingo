import { contentReviewApi, type LocalLearningSaved } from "@noquitlingo/api";
import type { DesktopSettingsSnapshot } from "./desktopBridge";

export type ContentReviewType = "podcast_episode";
export type ContentReviewEntityId = number | string;

export type ContentReviewSignalUpsert = {
  signal_type: "podcast_unclear_sentence" | string;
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

export async function getPodcastContentReviewQueue(
  limit = 20,
  settings?: DesktopSettingsSnapshot | null,
): Promise<ContentReviewQueueResponse> {
  void settings;
  const boundedLimit = Math.min(100, Math.max(1, Math.floor(limit)));

  const response =
    await contentReviewApi.getPodcastQueue<ContentReviewQueueItem>(
      boundedLimit,
    );
  return {
    items: response.items ?? [],
    due_count: response.due_count ?? 0,
    total_count: response.total_count ?? 0,
  };
}

export async function startContentReviewSession(
  itemId: ContentReviewEntityId,
  settings?: DesktopSettingsSnapshot | null,
): Promise<ContentReviewSessionStartResponse | null> {
  void settings;

  const response = await contentReviewApi.startSession(itemId);
  return response.review_session_id == null
    ? null
    : { ...response, review_session_id: response.review_session_id };
}

export async function completeContentReviewSession(
  request: ContentReviewCompleteRequest,
  settings?: DesktopSettingsSnapshot | null,
): Promise<ContentReviewSessionResultResponse | LocalLearningSaved> {
  void settings;
  return contentReviewApi.completeItem(request.itemId, {
    review_session_id: request.reviewSessionId,
    signal_count: request.signalCount,
    signals: request.signals,
    result_summary: request.resultSummary,
  }) as Promise<ContentReviewSessionResultResponse | LocalLearningSaved>;
}

export async function abandonContentReviewSession(
  request: ContentReviewAbandonRequest,
  settings?: DesktopSettingsSnapshot | null,
): Promise<ContentReviewSessionResultResponse | LocalLearningSaved> {
  void settings;
  return contentReviewApi.abandonItem(request.itemId, {
    review_session_id: request.reviewSessionId,
    result_summary: request.resultSummary,
  }) as Promise<ContentReviewSessionResultResponse | LocalLearningSaved>;
}
