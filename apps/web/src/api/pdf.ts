import {
  getSemanticBackgroundTasks,
  visualActivity,
} from "@lumoralingo/shared/current-activity";
import { getActivityPlatform } from "../currentActivity/platform";
import { apiGet, apiPost, apiPut, authFetch } from "./auth";
import { runWithRequestDeadline } from "@lumoralingo/api";
import { PDF_TEXT_WINDOW_LIMITS } from "@lumoralingo/shared/pdf-reader";
import { isExactDocumentRevision } from "@lumoralingo/shared/client-cache";
import { readPdfWindowResponse } from "./pdfWindowResponse";
import type { ContentOcrResponse } from "./comic";
import {
  readWebPageOcr,
  captureWebOcrRuntime,
  type PageOcrRequestOptions,
} from "./pageOcrCache";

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

export interface PdfVerifiedFlatLoadPolicy {
  version: 1;
  mode: "verified_flat_direct";
  page_count: number;
}

export type PdfLoadPolicy = PdfVerifiedFlatLoadPolicy;

export interface PdfBundle {
  id: string;
  source_type: "pdf";
  title: string;
  blocks?: PdfPageBlock[];
  metadata?: {
    page_count?: number;
    document_revision?: string;
    document_asset_path?: string;
    pdf_load_policy?: PdfLoadPolicy;
    page_refs?: Array<{
      index?: number;
      asset_path?: string;
      thumbnail_asset_path?: string;
      thumbnail_media_type?: string;
      width?: number | null;
      height?: number | null;
    }>;
    text_layer?: { pages?: PdfTextPage[] };
    capabilities?: {
      pdf_text_layer?: { available?: boolean | null };
      ocr?: {
        available?: boolean | null;
        triggers?: string[];
        provider?: string;
        execution?: "local" | "remote" | "test" | string;
        reason?: string | null;
      };
    };
  };
}

export interface PdfProgressResponse {
  source_type: string;
  source_id: string;
  document_revision?: string | null;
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
    documentRevision?: string;
    signal?: AbortSignal;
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
  if (options?.documentRevision) {
    params.set("document_revision", options.documentRevision);
  }
  if (options?.includeTextLayer) {
    const min = options.textLayerMinPage;
    const max = options.textLayerMaxPage;
    if (
      !isExactDocumentRevision(options.documentRevision) ||
      !Number.isSafeInteger(min) ||
      !Number.isSafeInteger(max) ||
      min! < 0 ||
      max! < min! ||
      max! - min! > 2
    )
      throw new Error("Invalid PDF text window");
    return runWithRequestDeadline(
      async (signal) =>
        readPdfWindowResponse(
          await authFetch(`/api/content/bundle?${params.toString()}`, {
            signal,
          }),
          signal,
        ) as Promise<PdfBundle>,
      PDF_TEXT_WINDOW_LIMITS.timeoutMs,
      options.signal,
    );
  }
  return apiGet(
    `/api/content/bundle?${params.toString()}`,
  ) as Promise<PdfBundle>;
};

export const getPdfProgress = async (
  sourceId: string,
  documentRevision?: string,
) => {
  const revisionQuery = documentRevision
    ? `&document_revision=${encodeURIComponent(documentRevision)}`
    : "";
  return apiGet(
    `/api/content/progress?source_type=pdf&source_id=${encodeURIComponent(sourceId)}${revisionQuery}`,
  ) as Promise<PdfProgressResponse>;
};

export const putPdfProgress = async (
  sourceId: string,
  pageIndex: number,
  documentRevision: string,
) => {
  return apiPut("/api/content/progress", {
    source_type: "pdf",
    source_id: sourceId,
    document_revision: documentRevision,
    anchor: { kind: "page", index: pageIndex },
  }) as Promise<PdfProgressResponse>;
};

type PdfOcrActivityRef = {
  taskId: string;
  platform: ReturnType<typeof getActivityPlatform>;
  sourceId: string;
  resource: { type: "pdf"; id: string };
};

const pdfOcrRefs = new Map<string, PdfOcrActivityRef>();
const pdfOcrPollTimers = new Map<string, ReturnType<typeof setTimeout>>();
let pdfOcrRuntime = captureWebOcrRuntime();
function currentPdfOcrRuntime() {
  if (!pdfOcrRuntime.isCurrent()) {
    for (const timer of pdfOcrPollTimers.values()) clearTimeout(timer);
    pdfOcrPollTimers.clear();
    pdfOcrRefs.clear();
    pdfOcrRuntime = captureWebOcrRuntime();
  }
  return pdfOcrRuntime;
}
const pdfOcrKey = (
  sourceId: string,
  pageIndex: number,
  documentRevision: string,
) => `${sourceId}:${documentRevision}:${pageIndex}`;
const hasPdfOcrTask = (taskId: string) =>
  getSemanticBackgroundTasks().some((task) => task.id === taskId);

async function fetchPdfOcrStatus(
  sourceId: string,
  pageIndex: number,
  documentRevision: string,
  options?: PageOcrRequestOptions,
): Promise<ContentOcrResponse> {
  if (isExactDocumentRevision(documentRevision))
    return readWebPageOcr(sourceId, pageIndex, documentRevision, {
      ...options,
      onLive: (response) => {
        options?.onLive?.(response);
        observePdfOcr(
          pdfOcrKey(sourceId, pageIndex, documentRevision),
          response,
        );
      },
    });
  return apiGet(
    `/api/content/ocr?source_id=${encodeURIComponent(
      sourceId,
    )}&target_kind=page&target_id=${encodeURIComponent(
      String(pageIndex),
    )}&document_revision=${encodeURIComponent(documentRevision)}`,
    options,
  ) as Promise<ContentOcrResponse>;
}

function observePdfOcr(key: string, response: ContentOcrResponse): void {
  const activityRef = pdfOcrRefs.get(key);
  if (!activityRef || !hasPdfOcrTask(activityRef.taskId)) return;
  if (response.status === "queued" || response.status === "scanning") {
    visualActivity.ocrProgress({
      ...activityRef,
      stage: response.status === "queued" ? "queued" : "processing",
    });
    return;
  }
  pdfOcrRefs.delete(key);
  if (response.status === "ready" || response.status === "no_text") {
    visualActivity.ocrCompleted(activityRef);
  } else {
    visualActivity.ocrFailed({
      ...activityRef,
      errorCode: "ocr_page_failed",
    });
  }
}

function schedulePdfOcrPoll(
  sourceId: string,
  pageIndex: number,
  documentRevision: string,
): void {
  const key = pdfOcrKey(sourceId, pageIndex, documentRevision);
  const runtime = currentPdfOcrRuntime();
  if (pdfOcrPollTimers.has(key)) return;
  const poll = async () => {
    const activityRef = pdfOcrRefs.get(key);
    if (
      !runtime.isCurrent() ||
      !activityRef ||
      !hasPdfOcrTask(activityRef.taskId)
    ) {
      if (!runtime.isCurrent()) return;
      pdfOcrPollTimers.delete(key);
      pdfOcrRefs.delete(key);
      return;
    }
    let nextDelay: number | null = null;
    try {
      const response = await fetchPdfOcrStatus(
        sourceId,
        pageIndex,
        documentRevision,
      );
      runtime.assert();
      if (!isExactDocumentRevision(documentRevision))
        observePdfOcr(key, response);
      if (hasPdfOcrTask(activityRef.taskId)) {
        nextDelay = 1500;
      }
    } catch {
      if (runtime.isCurrent() && hasPdfOcrTask(activityRef.taskId))
        nextDelay = 5000;
    } finally {
      if (runtime.isCurrent()) {
        pdfOcrPollTimers.delete(key);
        if (nextDelay !== null)
          pdfOcrPollTimers.set(key, setTimeout(poll, nextDelay));
        else pdfOcrRefs.delete(key);
      }
    }
  };
  pdfOcrPollTimers.set(key, setTimeout(poll, 1000));
}

export const getPdfOcrStatus = async (
  sourceId: string,
  pageIndex: number,
  documentRevision: string,
  options?: PageOcrRequestOptions,
) => {
  const runtime = currentPdfOcrRuntime();
  const response = await fetchPdfOcrStatus(
    sourceId,
    pageIndex,
    documentRevision,
    options,
  );
  runtime.assert(options?.signal);
  if (!isExactDocumentRevision(documentRevision))
    observePdfOcr(pdfOcrKey(sourceId, pageIndex, documentRevision), response);
  return response;
};

export const scanPdfOcrPage = async (
  sourceId: string,
  pageIndex: number,
  documentRevision: string,
  options?: RequestInit,
) => {
  const runtime = currentPdfOcrRuntime();
  const response = (await apiPost(
    "/api/content/ocr/scan",
    {
      source_id: sourceId,
      document_revision: documentRevision,
      target: { kind: "page", id: String(pageIndex), index: pageIndex },
      trigger: "manual_current_target",
      force: true,
    },
    options,
  )) as ContentOcrResponse;
  runtime.assert(options?.signal);
  const key = pdfOcrKey(sourceId, pageIndex, documentRevision);
  const activityRef: PdfOcrActivityRef = {
    taskId: `visual-ocr-page:${sourceId}:${pageIndex}:${Date.now()}`,
    platform: getActivityPlatform(),
    sourceId: "web:visual-ocr",
    resource: { type: "pdf", id: sourceId },
  };
  pdfOcrRefs.set(key, activityRef);
  visualActivity.ocrStarted({
    ...activityRef,
    stage: response.status === "queued" ? "queued" : "processing",
  });
  observePdfOcr(key, response);
  if (hasPdfOcrTask(activityRef.taskId)) {
    schedulePdfOcrPoll(sourceId, pageIndex, documentRevision);
  } else if (
    isExactDocumentRevision(documentRevision) &&
    (response.status === "ready" || response.status === "no_text")
  ) {
    void readWebPageOcr(sourceId, pageIndex, documentRevision, options).catch(
      () => {},
    );
  }
  return response;
};
