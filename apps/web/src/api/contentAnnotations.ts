import { apiDelete, apiGet, apiPost } from "./auth";

export type ContentAnnotationColor =
  "yellow" | "green" | "blue" | "pink" | "purple";

export interface ContentAnnotationRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ContentAnnotationQuadPoint {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  x3: number;
  y3: number;
  x4: number;
  y4: number;
}

export interface ContentAnnotationSelector {
  kind: "pdf-text-range";
  exact: string;
  prefix?: string | null;
  suffix?: string | null;
  page_text_hash?: string | null;
  start_offset?: number | null;
  end_offset?: number | null;
}

export type ContentAnnotationCoordinateSpace =
  "page_normalized_top_left_v1" | "pdf_user_space_v1";
export type ContentAnnotationPageBox = "cropBox" | "mediaBox";
export type ContentAnnotationPageRotation = 0 | 90 | 180 | 270;

export interface ContentAnnotation {
  id: number;
  user_id: string;
  source_type: "pdf";
  source_id: string;
  annotation_type: "highlight";
  document_revision?: string | null;
  page_index: number;
  text: string;
  rects: ContentAnnotationRect[];
  color: ContentAnnotationColor;
  coordinate_space?: ContentAnnotationCoordinateSpace | null;
  page_box?: ContentAnnotationPageBox | null;
  page_x?: number | null;
  page_y?: number | null;
  page_width?: number | null;
  page_height?: number | null;
  page_user_unit?: number | null;
  page_rotation?: ContentAnnotationPageRotation | null;
  pdf_quad_points?: ContentAnnotationQuadPoint[] | null;
  selector?: ContentAnnotationSelector | null;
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
  document_revision: string;
  page_index: number;
  text: string;
  rects: ContentAnnotationRect[];
  color: ContentAnnotationColor;
  coordinate_space?: ContentAnnotationCoordinateSpace | null;
  page_box?: ContentAnnotationPageBox | null;
  page_x?: number | null;
  page_y?: number | null;
  page_width?: number | null;
  page_height?: number | null;
  page_user_unit?: number | null;
  page_rotation?: ContentAnnotationPageRotation | null;
  pdf_quad_points?: ContentAnnotationQuadPoint[] | null;
  selector?: ContentAnnotationSelector | null;
}

export const getContentAnnotations = async (
  sourceType: "pdf",
  sourceId: string,
  documentRevision?: string | null,
  options?: { signal: AbortSignal },
) => {
  const revisionQuery = documentRevision
    ? `&document_revision=${encodeURIComponent(documentRevision)}`
    : "";
  return apiGet(
    `/api/content/annotations?source_type=${encodeURIComponent(sourceType)}&source_id=${encodeURIComponent(sourceId)}${revisionQuery}`,
    ...(options ? ([options] as const) : ([] as const)),
  ) as Promise<ContentAnnotationListResponse>;
};

export const createContentAnnotation = async (
  payload: CreateContentAnnotationPayload,
) => {
  return apiPost(
    "/api/content/annotations",
    payload,
  ) as Promise<ContentAnnotation>;
};

export const deleteContentAnnotation = async (
  annotationId: number,
  documentRevision: string,
) => {
  return apiDelete(
    `/api/content/annotations/${annotationId}?document_revision=${encodeURIComponent(documentRevision)}`,
  ) as Promise<{
    status: string;
  }>;
};
