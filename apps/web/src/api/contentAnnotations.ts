import { apiDelete, apiGet, apiPost } from "./auth";

export type ContentAnnotationColor = "yellow" | "green" | "blue" | "pink" | "purple";

export interface ContentAnnotationRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ContentAnnotation {
  id: number;
  user_id: string;
  source_type: "pdf";
  source_id: string;
  annotation_type: "highlight";
  page_index: number;
  text: string;
  rects: ContentAnnotationRect[];
  color: ContentAnnotationColor;
  created_at: string;
  updated_at: string;
}

export interface ContentAnnotationListResponse {
  items: ContentAnnotation[];
}

export interface CreateContentAnnotationPayload {
  source_type: "pdf";
  source_id: string;
  annotation_type: "highlight";
  page_index: number;
  text: string;
  rects: ContentAnnotationRect[];
  color: ContentAnnotationColor;
}

export const getContentAnnotations = async (sourceType: "pdf", sourceId: string) => {
  return apiGet(
    `/api/content/annotations?source_type=${encodeURIComponent(sourceType)}&source_id=${encodeURIComponent(sourceId)}`,
  ) as Promise<ContentAnnotationListResponse>;
};

export const createContentAnnotation = async (payload: CreateContentAnnotationPayload) => {
  return apiPost("/api/content/annotations", payload) as Promise<ContentAnnotation>;
};

export const deleteContentAnnotation = async (annotationId: number) => {
  return apiDelete(`/api/content/annotations/${annotationId}`) as Promise<{ status: string }>;
};
