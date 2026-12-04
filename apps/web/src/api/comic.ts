import {
  getSemanticBackgroundTasks,
  removeSemanticBackgroundTask,
  visualActivity,
} from "@lumoralingo/shared/current-activity";

import { getActivityPlatform } from "../currentActivity/platform";
import { apiGet, apiPost, apiPut } from "./auth";
import type { components } from "../types/schema";
import { isExactDocumentRevision } from "@lumoralingo/shared/client-cache";
import {
  readWebPageOcr,
  captureWebOcrRuntime,
  invalidateWebOcrResults,
  type PageOcrRequestOptions,
} from "./pageOcrCache";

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
  document_revision?: string | null;
  target: {
    kind: string;
    id: string;
    index?: number | null;
    label?: string | null;
  };
  status: "ready" | "no_text";
  image_width: number;
  image_height: number;
  coordinate_space:
    "original_image_pixels" | "preprocessed_image_pixels" | "unknown";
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
  document_revision?: string | null;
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
    document_revision?: string;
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

export const getComicProgress = async (
  sourceId: string,
  documentRevision?: string,
) => {
  return apiGet(
    `/api/content/progress?source_type=comic&source_id=${encodeURIComponent(sourceId)}${documentRevision ? `&document_revision=${encodeURIComponent(documentRevision)}` : ""}`,
  ) as Promise<ComicProgressResponse>;
};

export const putComicProgress = async (
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
) => {
  return apiPut("/api/content/progress", {
    source_type: "comic",
    source_id: sourceId,
    document_revision: documentRevision,
    anchor: { kind: "page", index: pageIndex },
  }) as Promise<ComicProgressResponse>;
};

type ComicPageOcrActivityRef = {
  taskId: string;
  platform: ReturnType<typeof getActivityPlatform>;
  sourceId: string;
  resource: { type: "comic"; id: string };
};

const comicPageOcrRefs = new Map<string, ComicPageOcrActivityRef>();
const comicPageOcrPollTimers = new Map<string, ReturnType<typeof setTimeout>>();
let comicOcrRuntime = captureWebOcrRuntime();
function currentComicOcrRuntime() {
  if (!comicOcrRuntime.isCurrent()) {
    for (const timer of comicPageOcrPollTimers.values()) clearTimeout(timer);
    for (const timer of comicOcrPollTimers.values()) clearTimeout(timer);
    comicPageOcrPollTimers.clear();
    comicOcrPollTimers.clear();
    comicPageOcrRefs.clear();
    comicOcrTitles.clear();
    comicOcrRuntime = captureWebOcrRuntime();
  }
  const runtime = comicOcrRuntime;
  return {
    isCurrent: () => runtime === comicOcrRuntime && runtime.isCurrent(),
    assert(signal?: AbortSignal | null) {
      runtime.assert(signal);
      if (runtime !== comicOcrRuntime)
        throw new DOMException("Comic OCR observation retired", "AbortError");
    },
  };
}

/** Retire client observation only; server jobs and completed results are retained. */
export function resetWebComicOcrRuntime(): void {
  for (const timer of comicPageOcrPollTimers.values()) clearTimeout(timer);
  for (const timer of comicOcrPollTimers.values()) clearTimeout(timer);
  comicPageOcrPollTimers.clear();
  comicOcrPollTimers.clear();
  comicPageOcrRefs.clear();
  comicOcrTitles.clear();
  comicOcrRuntime = captureWebOcrRuntime();
  for (const task of getSemanticBackgroundTasks()) {
    if (task.activity === "content_ocr" && task.resource?.type === "comic") {
      removeSemanticBackgroundTask(task.id);
    }
  }
}
const comicPageOcrKey = (
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
) => `${sourceId}:${pageIndex}:${documentRevision || "unversioned"}`;

async function fetchComicOcrStatus(
  sourceId: string,
  pageIndex: number,
  options?: PageOcrRequestOptions,
  documentRevision?: string,
): Promise<ContentOcrResponse> {
  const runtime = currentComicOcrRuntime();
  if (isExactDocumentRevision(documentRevision))
    return readWebPageOcr(sourceId, pageIndex, documentRevision, {
      ...options,
      onCached: (response) => {
        runtime.assert(options?.signal);
        options?.onCached?.(response);
      },
      onLive: (response) => {
        runtime.assert(options?.signal);
        options?.onLive?.(response);
        observeComicPageOcr(
          comicPageOcrKey(sourceId, pageIndex, documentRevision),
          response,
        );
      },
    });
  const response = (await apiGet(
    `/api/content/ocr?source_id=${encodeURIComponent(
      sourceId,
    )}&target_kind=page&target_id=${encodeURIComponent(String(pageIndex))}${documentRevision ? `&document_revision=${encodeURIComponent(documentRevision)}` : ""}`,
    options,
  )) as ContentOcrResponse;
  requireComicOcrIdentity(response, sourceId, documentRevision);
  return response;
}

function requireComicOcrIdentity(
  response: ContentOcrResponse,
  sourceId: string,
  documentRevision?: string,
) {
  if (
    response.source_id !== sourceId ||
    (documentRevision &&
      response.result &&
      response.result.document_revision !== documentRevision)
  )
    throw new Error(
      "Comic OCR response does not match the requested document.",
    );
}

function observeComicPageOcr(key: string, response: ContentOcrResponse): void {
  const activityRef = comicPageOcrRefs.get(key);
  if (!activityRef || !hasComicOcrTask(activityRef.taskId)) return;
  if (response.status === "queued" || response.status === "scanning") {
    visualActivity.ocrProgress({
      ...activityRef,
      stage: response.status === "queued" ? "queued" : "processing",
    });
    return;
  }
  comicPageOcrRefs.delete(key);
  if (response.status === "ready" || response.status === "no_text") {
    visualActivity.ocrCompleted(activityRef);
  } else {
    visualActivity.ocrFailed({
      ...activityRef,
      errorCode: "ocr_page_failed",
    });
  }
}

function scheduleComicPageOcrPoll(
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
): void {
  const key = comicPageOcrKey(sourceId, pageIndex, documentRevision);
  const runtime = currentComicOcrRuntime();
  if (comicPageOcrPollTimers.has(key)) return;
  const poll = async () => {
    const activityRef = comicPageOcrRefs.get(key);
    if (
      !runtime.isCurrent() ||
      !activityRef ||
      !hasComicOcrTask(activityRef.taskId)
    ) {
      if (!runtime.isCurrent()) return;
      comicPageOcrPollTimers.delete(key);
      comicPageOcrRefs.delete(key);
      return;
    }
    let nextDelay: number | null = null;
    try {
      const response = await fetchComicOcrStatus(
        sourceId,
        pageIndex,
        undefined,
        documentRevision,
      );
      runtime.assert();
      if (!isExactDocumentRevision(documentRevision))
        observeComicPageOcr(key, response);
      if (hasComicOcrTask(activityRef.taskId)) {
        nextDelay = 1500;
      }
    } catch {
      if (runtime.isCurrent() && hasComicOcrTask(activityRef.taskId))
        nextDelay = 5000;
    } finally {
      if (runtime.isCurrent()) {
        comicPageOcrPollTimers.delete(key);
        if (nextDelay !== null)
          comicPageOcrPollTimers.set(key, setTimeout(poll, nextDelay));
        else comicPageOcrRefs.delete(key);
      }
    }
  };
  comicPageOcrPollTimers.set(key, setTimeout(poll, 1000));
}

export const getComicOcrStatus = async (
  sourceId: string,
  pageIndex: number,
  options?: PageOcrRequestOptions,
  documentRevision?: string,
) => {
  const runtime = currentComicOcrRuntime();
  const response = await fetchComicOcrStatus(
    sourceId,
    pageIndex,
    options,
    documentRevision,
  );
  runtime.assert(options?.signal);
  if (!isExactDocumentRevision(documentRevision))
    observeComicPageOcr(
      comicPageOcrKey(sourceId, pageIndex, documentRevision),
      response,
    );
  return response;
};

export const scanComicOcrPage = async (
  sourceId: string,
  pageIndex: number,
  options?: RequestInit,
  documentRevision?: string,
) => {
  const runtime = currentComicOcrRuntime();
  const response = (await apiPost(
    "/api/content/ocr/scan",
    {
      source_id: sourceId,
      target: { kind: "page", id: String(pageIndex), index: pageIndex },
      trigger: "manual_current_target",
      force: true,
      ...(documentRevision ? { document_revision: documentRevision } : {}),
    },
    options,
  )) as ContentOcrResponse;
  runtime.assert(options?.signal);
  requireComicOcrIdentity(response, sourceId, documentRevision);
  const key = comicPageOcrKey(sourceId, pageIndex, documentRevision);
  const activityRef: ComicPageOcrActivityRef = {
    taskId: `visual-ocr-page:${sourceId}:${pageIndex}:${Date.now()}`,
    platform: getActivityPlatform(),
    sourceId: "web:visual-ocr",
    resource: { type: "comic", id: sourceId },
  };
  comicPageOcrRefs.set(key, activityRef);
  visualActivity.ocrStarted({
    ...activityRef,
    stage: response.status === "queued" ? "queued" : "processing",
  });
  observeComicPageOcr(key, response);
  if (hasComicOcrTask(activityRef.taskId)) {
    scheduleComicPageOcrPoll(sourceId, pageIndex, documentRevision);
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

const comicOcrPollTimers = new Map<string, ReturnType<typeof setTimeout>>();
const comicOcrTitles = new Map<string, string>();

const comicOcrTaskRef = (job: ContentOcrJobResponse) => ({
  taskId: `visual-ocr:${job.job_id}`,
  platform: getActivityPlatform(),
  sourceId: "web:visual-ocr",
  resource: {
    type: "comic" as const,
    id: job.source_id,
    title: comicOcrTitles.get(job.source_id),
  },
});

const hasComicOcrTask = (taskId: string) =>
  getSemanticBackgroundTasks().some((task) => task.id === taskId);

const comicOcrJobListeners = new Map<
  string,
  Set<(job: ContentOcrJobResponse) => void>
>();

export function subscribeComicOcrItemJob(
  sourceId: string,
  listener: (job: ContentOcrJobResponse) => void,
) {
  const listeners = comicOcrJobListeners.get(sourceId) ?? new Set();
  listeners.add(listener);
  comicOcrJobListeners.set(sourceId, listeners);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) comicOcrJobListeners.delete(sourceId);
  };
}

export async function getComicOcrCapability(signal: AbortSignal) {
  const capability = await apiGet<
    components["schemas"]["ContentOcrCapability"]
  >("/api/content/ocr/capability", { signal });
  return capability?.comic_item_jobs === true;
}

function observeComicOcrJob(job: ContentOcrJobResponse): void {
  comicOcrJobListeners.get(job.source_id)?.forEach((listener) => listener(job));
  const taskRef = comicOcrTaskRef(job);
  const progress = Math.max(0, Math.min(1, job.progress_percent / 100));
  if (job.status === "queued" || job.status === "processing") {
    if (hasComicOcrTask(taskRef.taskId)) {
      visualActivity.ocrProgress({
        ...taskRef,
        progress,
        stage: job.status,
      });
    } else {
      visualActivity.ocrStarted({
        ...taskRef,
        progress,
        stage: job.status,
      });
    }
    return;
  }
  if (!hasComicOcrTask(taskRef.taskId)) return;
  invalidateWebOcrResults();
  comicOcrTitles.delete(job.source_id);
  if (job.status === "completed") {
    visualActivity.ocrCompleted({
      ...taskRef,
      processedCount: job.processed_targets,
      totalCount: job.total_targets,
    });
  } else {
    visualActivity.ocrFailed({
      ...taskRef,
      errorCode: job.status === "cancelled" ? "ocr_cancelled" : "ocr_failed",
    });
  }
}

async function fetchComicOcrItemJob(
  sourceId: string,
  options?: RequestInit,
): Promise<ContentOcrJobStatusResponse> {
  return apiGet(
    `/api/content/ocr/jobs?source_id=${encodeURIComponent(sourceId)}&scope=item`,
    options,
  ) as Promise<ContentOcrJobStatusResponse>;
}

function scheduleComicOcrPoll(sourceId: string): void {
  const runtime = currentComicOcrRuntime();
  if (comicOcrPollTimers.has(sourceId)) return;
  const poll = async () => {
    let nextDelay: number | null = null;
    try {
      runtime.assert();
      const response = await fetchComicOcrItemJob(sourceId);
      runtime.assert();
      if (response.job) observeComicOcrJob(response.job);
      if (
        response.job &&
        (response.job.status === "queued" ||
          response.job.status === "processing") &&
        hasComicOcrTask(`visual-ocr:${response.job.job_id}`)
      ) {
        nextDelay = 2000;
      }
    } catch {
      const hasTrackedSource = getSemanticBackgroundTasks().some(
        (task) => task.domain === "visual" && task.resource.id === sourceId,
      );
      if (runtime.isCurrent() && hasTrackedSource) nextDelay = 5000;
    } finally {
      if (runtime.isCurrent()) {
        comicOcrPollTimers.delete(sourceId);
        if (nextDelay !== null)
          comicOcrPollTimers.set(sourceId, setTimeout(poll, nextDelay));
        else comicOcrTitles.delete(sourceId);
      }
    }
  };
  comicOcrPollTimers.set(sourceId, setTimeout(poll, 2000));
}

export const startComicOcrItemJob = async (
  sourceId: string,
  title?: string,
) => {
  const runtime = currentComicOcrRuntime();
  const job = (await apiPost("/api/content/ocr/jobs", {
    source_id: sourceId,
    scope: "item",
    trigger: "manual_item_batch",
    force: true,
  })) as ContentOcrJobResponse;
  runtime.assert();
  if (title?.trim()) comicOcrTitles.set(sourceId, title.trim());
  observeComicOcrJob(job);
  if (job.status === "queued" || job.status === "processing") {
    scheduleComicOcrPoll(sourceId);
  }
  return job;
};

export const getComicOcrItemJob = async (
  sourceId: string,
  options?: RequestInit,
) => {
  const runtime = currentComicOcrRuntime();
  const response = await fetchComicOcrItemJob(sourceId, options);
  runtime.assert(options?.signal);
  if (response.job) {
    observeComicOcrJob(response.job);
    if (
      response.job.status === "queued" ||
      response.job.status === "processing"
    ) {
      scheduleComicOcrPoll(sourceId);
    }
  }
  return response;
};
