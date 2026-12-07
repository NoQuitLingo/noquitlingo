import { apiGet, apiPost, apiPut } from "../auth";
import type { components } from "../schema";

export type PageProgressSyncRequest =
  components["schemas"]["PageProgressSyncRequest"];

export type ReadingProgressResolution =
  components["schemas"]["ReadingProgressResolutionResponse"];
export type ReadingProgressReplayRequest =
  components["schemas"]["ReadingProgressReplayRequest"];
export type ReadingChapterCompletionRequest =
  components["schemas"]["ReadingChapterCompletionRequest"];
export type ReadingProgressResolutionRequest = {
  source_type: "epub" | "plain_text";
  source_id: string;
  anchor: ContentAnchor;
};

export type ContentAnchor =
  { kind: "sentence"; index: number } | { kind: "page"; index: number };

export interface ContentProgressResponse {
  source_type: string;
  source_id: string;
  document_revision?: string | null;
  anchor: ContentAnchor | null;
  updated_at: string | null;
  is_completed?: boolean;
  completed_at?: string | null;
  progress_version?: string | null;
}

export interface ContentProgressRequest {
  source_type: string;
  source_id: string;
  document_revision?: string | null;
  anchor: ContentAnchor;
}

export interface ContentActivityRequest {
  event_id?: string;
  source_type: string;
  source_id: string;
  mode: "reading" | "sentence_study" | "youtube";
  local_date: string;
  active_seconds_delta: number;
  anchor?: ContentAnchor | null;
  update_resume?: boolean;
  document_revision?: string | null;
}

export type ContentActivityAcceptance = {
  status: "ok" | "saved";
  event_id?: string;
};
let activityWriter:
  | ((
      data: ContentActivityRequest,
      options?: RequestInit,
    ) => Promise<ContentActivityAcceptance>)
  | undefined;
export function bindContentActivityWriter(
  writer: NonNullable<typeof activityWriter>,
) {
  activityWriter = writer;
  return () => {
    if (activityWriter === writer) activityWriter = undefined;
  };
}
const progressMutationIdentity = (request: {
  source_type: string;
  source_id: string;
  document_revision?: string | null;
}) => ({
  sourceType: request.source_type,
  sourceId: request.source_id,
  documentRevision: request.document_revision ?? null,
});
export const contentProgressApi = {
  syncPageProgress(
    request: PageProgressSyncRequest,
    options?: Pick<RequestInit, "signal">,
  ): Promise<ContentProgressResponse> {
    return apiPost("/api/content/progress/sync", request, {
      ...options,
      cache: "no-store",
      contentProgressMutation: progressMutationIdentity(request),
    });
  },

  replayReadingProgress(
    request: ReadingProgressReplayRequest,
    options?: Pick<RequestInit, "signal">,
  ): Promise<ContentProgressResponse> {
    return apiPost("/api/content/progress/replay", request, {
      ...options,
      cache: "no-store",
      contentProgressMutation: progressMutationIdentity(request),
    });
  },

  completeReadingChapter(
    request: ReadingChapterCompletionRequest,
  ): Promise<ContentProgressResponse> {
    return apiPost("/api/content/progress/completion", request, {
      cache: "no-store",
      contentProgressMutation: progressMutationIdentity({
        ...request,
        source_type: "epub",
      }),
    });
  },

  resolveReadingProgress(
    request: ReadingProgressResolutionRequest,
    options?: Pick<RequestInit, "signal">,
  ): Promise<ReadingProgressResolution> {
    const params = new URLSearchParams({
      source_type: request.source_type,
      source_id: request.source_id,
      anchor_kind: request.anchor.kind,
      anchor_index: String(request.anchor.index),
    });
    return apiGet(`/api/content/progress/resolve?${params}`, {
      ...options,
      cache: "no-store",
    });
  },

  getProgress(
    sourceType: string,
    sourceId: string,
    documentRevision?: string,
  ): Promise<ContentProgressResponse> {
    const revisionQuery = documentRevision
      ? `&document_revision=${encodeURIComponent(documentRevision)}`
      : "";
    return apiGet(
      `/api/content/progress?source_type=${encodeURIComponent(sourceType)}&source_id=${encodeURIComponent(sourceId)}${revisionQuery}`,
    ) as Promise<ContentProgressResponse>;
  },

  putProgress(
    data: ContentProgressRequest,
    options?: RequestInit,
  ): Promise<ContentProgressResponse> {
    return apiPut("/api/content/progress", data, {
      ...options,
      contentProgressMutation: progressMutationIdentity(data),
    }) as Promise<ContentProgressResponse>;
  },

  postActivity(
    data: ContentActivityRequest,
    options?: RequestInit,
  ): Promise<ContentActivityAcceptance> {
    return activityWriter
      ? activityWriter(data, options)
      : contentProgressApi.sendActivity(data, options);
  },

  /** Network command owner. Replay calls this directly, preserving event_id. */
  sendActivity(
    data: ContentActivityRequest,
    options?: RequestInit,
  ): Promise<ContentActivityAcceptance> {
    return apiPost("/api/content/activity", data, options);
  },
};
