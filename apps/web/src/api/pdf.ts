import { apiGet, apiPost, apiPut } from "./auth";
import type { ContentOcrResponse } from "./comic";

export interface PdfPageBlock {
  type?: string;
  page_index?: number | null;
  image_path?: string | null;
  image_width?: number | null;
  image_height?: number | null;
  alt?: string | null;
}

export interface PdfTextToken {
  id: string;
  text: string;
  normalized?: string | null;
  bbox?: { x: number; y: number; width: number; height: number } | null;
}

export interface PdfTextSpan {
  id: string;
  text: string;
  reading_order?: number | null;
  bbox?: { x: number; y: number; width: number; height: number } | null;
  tokens?: PdfTextToken[];
}

export interface PdfTextPage {
  page_index: number;
  coordinate_space?: { width?: number | null; height?: number | null } | null;
  spans?: PdfTextSpan[];
}

export interface PdfBundle {
  id: string;
  source_type: "pdf";
  title: string;
  blocks?: PdfPageBlock[];
  metadata?: {
    page_count?: number;
    document_asset_path?: string;
    page_refs?: Array<{
      index?: number;
      asset_path?: string;
      width?: number | null;
      height?: number | null;
    }>;
    text_layer?: { pages?: PdfTextPage[] };
    capabilities?: {
      pdf_text_layer?: { available?: boolean | null };
    };
  };
}

export interface PdfProgressResponse {
  source_type: string;
  source_id: string;
  anchor: { kind: "page"; index: number } | null;
  updated_at: string | null;
  is_completed?: boolean;
  completed_at?: string | null;
}

export const getPdfBundle = async (
  sourceId: string,
  options?: {
    includeTextLayer?: boolean;
    textLayerMinPage?: number;
    textLayerMaxPage?: number;
  },
) => {
  const params = new URLSearchParams({ source_id: sourceId });
  if (options?.includeTextLayer) params.set("include_text_layer", "true");
  if (typeof options?.textLayerMinPage === "number") {
    params.set("text_layer_min_page", String(options.textLayerMinPage));
  }
  if (typeof options?.textLayerMaxPage === "number") {
    params.set("text_layer_max_page", String(options.textLayerMaxPage));
  }
  return apiGet(
    `/api/content/bundle?${params.toString()}`,
  ) as Promise<PdfBundle>;
};

export const getPdfProgress = async (sourceId: string) => {
  return apiGet(
    `/api/content/progress?source_type=pdf&source_id=${encodeURIComponent(sourceId)}`,
  ) as Promise<PdfProgressResponse>;
};

export const putPdfProgress = async (sourceId: string, pageIndex: number) => {
  return apiPut("/api/content/progress", {
    source_type: "pdf",
    source_id: sourceId,
    anchor: { kind: "page", index: pageIndex },
  }) as Promise<PdfProgressResponse>;
};

export const getPdfOcrStatus = async (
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

export const scanPdfOcrPage = async (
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
