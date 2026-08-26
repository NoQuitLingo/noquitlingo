import { buildVisualReadingActivityRequest } from "@lumoralingo/shared";

import { apiGet, apiPost, apiPut } from "./auth";

export interface ContentOcrBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ContentOcrRegion {
  id: string;
  text: string;
  reading_order: number;
  bbox?: ContentOcrBBox | null;
  confidence?: number | null;
  recognition_confidence?: number | null;
  geometry_quality: "provider" | "estimated" | "untrusted" | "none";
  geometry_source:
    | "line_detector"
    | "layout_block"
    | "word_detector"
    | "recognizer_derived_word"
    | "estimated_from_line"
    | "none";
}

export interface ContentOcrResult {
  source_id: string;
  target: { kind: string; id: string; index?: number | null; label?: string | null };
  status: "ready" | "no_text";
  image_width: number;
  image_height: number;
  coordinate_space: "original_image_pixels" | "preprocessed_image_pixels" | "unknown";
  coordinate_unit: "pixel" | "relative" | "unknown";
  geometry_backprojected: boolean;
  regions?: ContentOcrRegion[];
}

export interface ContentOcrResponse {
  status:
    | "missing"
    | "queued"
    | "scanning"
    | "ready"
    | "no_text"
    | "failed"
    | "unavailable";
  source_id: string;
  result?: ContentOcrResult | null;
  error_code?: string | null;
}

export interface ContentOcrJobResponse {
  schema_version?: string;
  job_id: number;
  source_id: string;
  source_type: "comic";
  scope: "item";
  trigger: "manual_item_batch";
  status: "queued" | "processing" | "completed" | "failed" | "cancelled";
  total_targets: number;
  processed_targets: number;
  ready_targets: number;
  no_text_targets: number;
  failed_targets: number;
  progress_percent: number;
  last_error?: string | null;
  started_at?: string | null;
  completed_at?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
}

export interface ContentOcrJobStatusResponse {
  schema_version?: string;
  job?: ContentOcrJobResponse | null;
}

export interface ComicCatalogItem {
  id?: string;
  filename?: string;
  title?: string;
  format?: string;
  page_count?: number;
  thumbnail_url?: string | null;
  metadata?: Record<string, unknown> | null;
  source_id?: string;
  progress?: ComicProgressResponse | null;
  card_state?: "continue" | "new" | "completed" | "unreadable" | string;
  last_read_at?: string | null;
  is_completed?: boolean;
  completed_at?: string | null;
  native_progress_label?: string | null;
  progress_percent?: number | null;
}

export interface ComicPageBlock {
  type?: string;
  page_index?: number | null;
  image_path?: string | null;
  image_width?: number | null;
  image_height?: number | null;
  alt?: string | null;
}

export interface ComicBundle {
  id: string;
  source_type: "comic";
  title: string;
  blocks?: ComicPageBlock[];
  metadata?: {
    page_count?: number;
    page_refs?: Array<{
      index?: number;
      asset_path?: string;
      width?: number | null;
      height?: number | null;
    }>;
  };
}

export interface ComicProgressResponse {
  source_type: string;
  source_id: string;
  anchor: { kind: "page"; index: number } | null;
  updated_at: string | null;
  is_completed?: boolean;
  completed_at?: string | null;
}

export const listComics = async () => {
  return apiGet("/api/content/catalog/comic") as Promise<{
    source_type: "comic";
    items?: ComicCatalogItem[];
  }>;
};

export const refreshVisualReadingIndex = async () => {
  return apiPost(
    "/api/content/index/refresh?scope=visual-reading&wait=true",
    {},
  ) as Promise<unknown>;
};

export const getComicBundle = async (sourceId: string) => {
  return apiGet(
    `/api/content/bundle?source_id=${encodeURIComponent(sourceId)}`,
  ) as Promise<ComicBundle>;
};

export const getComicProgress = async (sourceId: string) => {
  return apiGet(
    `/api/content/progress?source_type=comic&source_id=${encodeURIComponent(sourceId)}`,
  ) as Promise<ComicProgressResponse>;
};

export const putComicProgress = async (sourceId: string, pageIndex: number) => {
  return apiPut("/api/content/progress", {
    source_type: "comic",
    source_id: sourceId,
    anchor: { kind: "page", index: pageIndex },
  }) as Promise<ComicProgressResponse>;
};

export const postComicActivity = async (
  sourceId: string,
  activeSecondsDelta: number,
) => {
  const now = new Date();
  const localDate = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(
    2,
    "0",
  )}-${String(now.getDate()).padStart(2, "0")}`;
  return apiPost(
    "/api/content/activity",
    buildVisualReadingActivityRequest({
      sourceType: "comic",
      sourceId,
      localDate,
      activeSecondsDelta,
    }),
  ) as Promise<{ status: "ok" }>;
};

export const getComicOcrStatus = async (
  sourceId: string,
  pageIndex: number,
  options?: RequestInit,
) => {
  return apiGet(
    `/api/content/ocr?source_id=${encodeURIComponent(
      sourceId,
    )}&target_kind=page&target_id=${encodeURIComponent(String(pageIndex))}`,
    options,
  ) as Promise<ContentOcrResponse>;
};

export const scanComicOcrPage = async (
  sourceId: string,
  pageIndex: number,
  options?: RequestInit,
) => {
  return apiPost(
    "/api/content/ocr/scan",
      {
        source_id: sourceId,
        target: { kind: "page", id: String(pageIndex), index: pageIndex },
        trigger: "manual_current_target",
        force: true,
      },
      options,
    ) as Promise<ContentOcrResponse>;
};

export const startComicOcrItemJob = async (sourceId: string) => {
  return apiPost("/api/content/ocr/jobs", {
    source_id: sourceId,
    scope: "item",
    trigger: "manual_item_batch",
    force: true,
  }) as Promise<ContentOcrJobResponse>;
};

export const getComicOcrItemJob = async (
  sourceId: string,
  options?: RequestInit,
) => {
  return apiGet(
    `/api/content/ocr/jobs?source_id=${encodeURIComponent(sourceId)}&scope=item`,
    options,
  ) as Promise<ContentOcrJobStatusResponse>;
};
