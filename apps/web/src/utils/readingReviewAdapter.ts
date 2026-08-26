import { apiGet, apiPost, apiPut } from "../api/auth";
import type { ReadingReviewSignalPayload } from "@lumoralingo/shared";
import type { DesktopSettingsSnapshot } from "./desktopBridge";

export type ReadingReviewEntityId = number | string;

export type ReadingReviewQueueItem = {
  id: ReadingReviewEntityId;
  unit_source_id: string;
  source_type: string;
  title: string;
  subtitle?: string | null;
  due_at: string;
  last_review_at?: string | null;
  enrolled_at: string;
  metadata?: Record<string, unknown>;
};

export type ReadingReviewTarget = {
  query_type: "word" | "phrase";
  normalized_query: string;
  sentence_index: number;
  sentence_text: string;
};

export type ReadingReviewQueueResponse = {
  items: ReadingReviewQueueItem[];
  due_count: number;
  total_count: number;
};

export type StartReadingReviewSessionResponse = {
  session_id: ReadingReviewEntityId;
  item: ReadingReviewQueueItem;
  resumed: boolean;
  progress?: { sentence_index?: number | null } | null;
  signals: ReadingReviewSignalPayload[];
  review_targets?: ReadingReviewTarget[];
  highlight_sentence_indexes?: number[];
};

const endpointId = (id: ReadingReviewEntityId) =>
  encodeURIComponent(String(id));

export async function getReadingReviewQueue(
  limit = 20,
  settings?: DesktopSettingsSnapshot | null,
): Promise<ReadingReviewQueueResponse> {
  void settings;
  const boundedLimit = Math.min(100, Math.max(1, Math.floor(limit)));
  return apiGet(
    `/api/reading-review/queue?limit=${boundedLimit}`,
  ) as Promise<ReadingReviewQueueResponse>;
}

export async function startReadingReviewSession(
  itemId: ReadingReviewEntityId,
  settings?: DesktopSettingsSnapshot | null,
): Promise<StartReadingReviewSessionResponse> {
  void settings;
  return apiPost(
    `/api/reading-review/items/${endpointId(itemId)}/sessions`,
    {},
  ) as Promise<StartReadingReviewSessionResponse>;
}

export async function recordReadingReviewSignal(
  sessionId: ReadingReviewEntityId,
  unitSourceId: string,
  signal: ReadingReviewSignalPayload,
  settings?: DesktopSettingsSnapshot | null,
): Promise<ReadingReviewSignalPayload> {
  void settings;
  return apiPost(
    `/api/reading-review/sessions/${endpointId(sessionId)}/signals`,
    {
      unit_source_id: unitSourceId,
      sentence_index: signal.sentence_index,
      sentence_text: signal.sentence_text,
      query: signal.normalized_query,
      metadata: signal.metadata,
    },
  ) as Promise<ReadingReviewSignalPayload>;
}

export async function saveReadingReviewProgress(
  sessionId: ReadingReviewEntityId,
  sentenceIndex: number | null,
  settings?: DesktopSettingsSnapshot | null,
) {
  void settings;
  return apiPut(
    `/api/reading-review/sessions/${endpointId(sessionId)}/progress`,
    { progress: { sentence_index: sentenceIndex } },
  );
}

export async function completeReadingReviewSession(
  sessionId: ReadingReviewEntityId,
  settings?: DesktopSettingsSnapshot | null,
) {
  void settings;
  return apiPost(
    `/api/reading-review/sessions/${endpointId(sessionId)}/complete`,
    {},
  );
}
