import { apiGet, apiPost, apiPut } from "../auth";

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
}

export interface ContentProgressRequest {
  source_type: string;
  source_id: string;
  document_revision?: string | null;
  anchor: ContentAnchor;
}

export interface ContentActivityRequest {
  source_type: string;
  source_id: string;
  mode: "reading" | "sentence_study" | "youtube";
  local_date: string;
  active_seconds_delta: number;
  anchor?: ContentAnchor | null;
}

export const contentProgressApi = {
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

  putProgress(data: ContentProgressRequest): Promise<ContentProgressResponse> {
    return apiPut(
      "/api/content/progress",
      data,
    ) as Promise<ContentProgressResponse>;
  },

  postActivity(data: ContentActivityRequest): Promise<{ status: "ok" }> {
    return apiPost("/api/content/activity", data) as Promise<{ status: "ok" }>;
  },
};
