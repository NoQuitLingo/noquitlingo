import {
  apiGet,
  apiPost,
  contentOcrApi,
  contentProgressApi,
} from "@noquitlingo/api";
import {
  getSemanticBackgroundTasks,
  removeSemanticBackgroundTask,
  visualActivity,
} from "@noquitlingo/shared/current-activity";
import type {
  ContentOcrJobResponse,
  ContentOcrJobStatusResponse,
  ContentOcrResponse,
  ContentOcrResult,
  ContentOcrRegion,
  ContentProgressResponse,
} from "@noquitlingo/api";
import { getComicSourceId } from "./comicReaderState";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { isExactDocumentRevision } from "@noquitlingo/shared/client-cache";
import {
  readMobilePageOcr,
  type PageOcrRequestOptions,
} from "../../lib/mobilePageOcrCache";

export interface ComicCatalogItem {
  id?: string;
  filename?: string;
  title?: string;
  format?: string;
  page_count?: number;
  thumbnail_url?: string | null;
  metadata?: Record<string, unknown> | null;
  source_id?: string;
  progress?: ContentProgressResponse | null;
  card_state?: "continue" | "new" | "completed" | "unreadable" | string;
  last_read_at?: string | null;
  is_completed?: boolean;
  completed_at?: string | null;
  native_progress_label?: string | null;
  progress_percent?: number | null;
}

export interface ComicCatalogResponse {
  source_type?: "comic";
  items?: ComicCatalogItem[];
}

export interface ComicPageBlock {
  type?: string;
  page_index?: number | null;
  image_path?: string | null;
  image_width?: number | null;
  image_height?: number | null;
  alt?: string | null;
}

export interface ComicPageRef {
  index?: number;
  asset_path?: string;
  width?: number | null;
  height?: number | null;
}

export interface ComicBundle {
  id: string;
  source_type: "comic" | "pdf";
  title: string;
  blocks?: ComicPageBlock[];
  metadata?: {
    page_count?: number;
    page_refs?: ComicPageRef[];
    document_revision?: string;
  };
}

export type {
  ContentOcrJobResponse,
  ContentOcrJobStatusResponse,
  ContentOcrResponse,
  ContentOcrResult,
  ContentOcrRegion,
  ContentProgressResponse,
};

export interface ComicCatalogItemWithProgress extends ComicCatalogItem {
  source_id?: string;
  progress?: ContentProgressResponse | null;
}

export const listComics = async () =>
  apiGet("/api/content/catalog/comic") as Promise<ComicCatalogResponse>;

export const refreshVisualReadingIndex = async () =>
  apiPost(
    "/api/content/index/refresh?scope=visual-reading&wait=true",
    {},
  ) as Promise<unknown>;

export const getComicBundle = async (sourceId: string) =>
  apiGet(
    `/api/content/bundle?source_id=${encodeURIComponent(sourceId)}`,
  ) as Promise<ComicBundle>;

export const getPdfBundle = getComicBundle;

export const getComicProgress = (sourceId: string, documentRevision?: string) =>
  contentProgressApi.getProgress("comic", sourceId, documentRevision);

export const getPdfProgress = (sourceId: string, documentRevision?: string) =>
  contentProgressApi.getProgress("pdf", sourceId, documentRevision);

type PageOcrResourceType = "comic" | "pdf";
type PageOcrActivityRef = {
  taskId: string;
  platform: "mobile";
  sourceId: string;
  resource: { type: PageOcrResourceType; id: string };
};

let ocrRuntimeEpoch = 0;
let comicRuntimeEpoch = 0;

function captureOcrRuntime(resourceType: PageOcrResourceType = "comic") {
  const epoch = ocrRuntimeEpoch;
  const comicEpoch = comicRuntimeEpoch;
  return () =>
    epoch === ocrRuntimeEpoch &&
    (resourceType !== "comic" || comicEpoch === comicRuntimeEpoch);
}
const pageOcrRequests = new Map<string, Promise<ContentOcrResponse>>();
const itemOcrRequests = new Map<string, Promise<ContentOcrJobStatusResponse>>();
export type ComicOcrJobEvent =
  | { kind: "job"; sourceId: string; job: ContentOcrJobResponse | null }
  | { kind: "reset" };
const comicOcrJobListeners = new Set<(event: ComicOcrJobEvent) => void>();

export function subscribeComicOcrItemJobs(
  listener: (event: ComicOcrJobEvent) => void,
) {
  comicOcrJobListeners.add(listener);
  return () => {
    comicOcrJobListeners.delete(listener);
  };
}

function assertOcrRuntime(
  isCurrent: () => boolean,
  signal?: AbortSignal | null,
): void {
  if (isCurrent() && !signal?.aborted) return;
  const error = new Error("OCR request no longer active");
  error.name = "AbortError";
  throw error;
}

const pageOcrRefs = new Map<string, PageOcrActivityRef>();
const pageOcrPollTimers = new Map<string, ReturnType<typeof setTimeout>>();
const pageOcrKey = (
  resourceType: PageOcrResourceType,
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
) =>
  `${resourceType}:${sourceId}:${documentRevision || "unversioned"}:${pageIndex}`;
const hasPageOcrTask = (taskId: string) =>
  getSemanticBackgroundTasks().some((task) => task.id === taskId);

function observePageOcr(key: string, response: ContentOcrResponse): void {
  const activityRef = pageOcrRefs.get(key);
  if (!activityRef || !hasPageOcrTask(activityRef.taskId)) return;
  if (response.status === "queued" || response.status === "scanning") {
    visualActivity.ocrProgress({
      ...activityRef,
      stage: response.status === "queued" ? "queued" : "processing",
    });
    return;
  }
  pageOcrRefs.delete(key);
  if (response.status === "ready" || response.status === "no_text") {
    visualActivity.ocrCompleted(activityRef);
  } else {
    visualActivity.ocrFailed({
      ...activityRef,
      errorCode: "ocr_page_failed",
    });
  }
}

function schedulePageOcrPoll(
  resourceType: PageOcrResourceType,
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
): void {
  const key = pageOcrKey(resourceType, sourceId, pageIndex, documentRevision);
  if (pageOcrPollTimers.has(key)) return;
  const isCurrent = captureOcrRuntime(resourceType);
  const poll = async () => {
    let nextDelay: number | null = null;
    const activityRef = pageOcrRefs.get(key);
    try {
      if (!isCurrent() || !activityRef || !hasPageOcrTask(activityRef.taskId))
        return;
      await getPageOcrStatus(
        resourceType,
        sourceId,
        pageIndex,
        documentRevision,
      );
      if (hasPageOcrTask(activityRef.taskId)) nextDelay = 1500;
    } catch {
      if (activityRef && hasPageOcrTask(activityRef.taskId)) nextDelay = 5000;
    } finally {
      if (isCurrent()) {
        pageOcrPollTimers.delete(key);
        if (nextDelay !== null)
          pageOcrPollTimers.set(key, setTimeout(poll, nextDelay));
      }
    }
  };
  pageOcrPollTimers.set(key, setTimeout(poll, 1000));
}

function getPageOcrStatus(
  resourceType: PageOcrResourceType,
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
  options?: PageOcrRequestOptions,
): Promise<ContentOcrResponse> {
  const key = pageOcrKey(resourceType, sourceId, pageIndex, documentRevision);
  // Only default reads share transport. Explicit options/signals retain their
  // own cancellation/header semantics; one consumer cannot abort another.
  if (!options && pageOcrRequests.has(key)) return pageOcrRequests.get(key)!;
  const isCurrent = captureOcrRuntime(resourceType);
  const request = (async () => {
    const target = { kind: "page" as const, id: String(pageIndex) };
    let liveResponse = !isExactDocumentRevision(documentRevision);
    const response = isExactDocumentRevision(documentRevision)
      ? await readMobilePageOcr(sourceId, pageIndex, documentRevision, {
          ...options,
          onLive: (response) => {
            assertOcrRuntime(isCurrent, options?.signal);
            liveResponse = true;
            options?.onLive?.(response);
          },
          onCached: (cached) => {
            assertOcrRuntime(isCurrent, options?.signal);
            options?.onCached?.(cached);
          },
        })
      : documentRevision
        ? await contentOcrApi.getStatus(sourceId, target, options, {
            documentRevision,
          })
        : await contentOcrApi.getStatus(sourceId, target, options);
    assertOcrRuntime(isCurrent, options?.signal);
    if (liveResponse) observePageOcr(key, response);
    return response;
  })().finally(() => {
    if (pageOcrRequests.get(key) === request) pageOcrRequests.delete(key);
  });
  if (!options) pageOcrRequests.set(key, request);
  return request;
}

async function scanPageOcr(
  resourceType: PageOcrResourceType,
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
  options?: RequestInit,
) {
  const isCurrent = captureOcrRuntime(resourceType);
  const response = await contentOcrApi.scan(
    sourceId,
    { kind: "page", id: String(pageIndex), index: pageIndex },
    options,
    {
      force: true,
      ...(documentRevision ? { documentRevision } : {}),
    },
  );
  assertOcrRuntime(isCurrent, options?.signal);
  const key = pageOcrKey(resourceType, sourceId, pageIndex, documentRevision);
  const activityRef: PageOcrActivityRef = {
    taskId: `visual-ocr-page:${sourceId}:${pageIndex}:${Date.now()}`,
    platform: "mobile",
    sourceId: "mobile:visual-ocr",
    resource: { type: resourceType, id: sourceId },
  };
  pageOcrRefs.set(key, activityRef);
  visualActivity.ocrStarted({
    ...activityRef,
    stage: response.status === "queued" ? "queued" : "processing",
  });
  observePageOcr(key, response);
  if (hasPageOcrTask(activityRef.taskId)) {
    schedulePageOcrPoll(resourceType, sourceId, pageIndex, documentRevision);
  } else if (
    isExactDocumentRevision(documentRevision) &&
    (response.status === "ready" || response.status === "no_text")
  ) {
    void readMobilePageOcr(
      sourceId,
      pageIndex,
      documentRevision,
      options,
    ).catch(() => {});
  }
  return response;
}

export const getComicOcrStatus = (
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
  options?: PageOcrRequestOptions,
) => getPageOcrStatus("comic", sourceId, pageIndex, documentRevision, options);

export const getPdfOcrStatus = (
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
  options?: PageOcrRequestOptions,
) => getPageOcrStatus("pdf", sourceId, pageIndex, documentRevision, options);

export const scanComicOcrPage = (
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
  options?: RequestInit,
) => scanPageOcr("comic", sourceId, pageIndex, documentRevision, options);

export const scanPdfOcrPage = (
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
  options?: RequestInit,
) => scanPageOcr("pdf", sourceId, pageIndex, documentRevision, options);

const comicOcrPollTimers = new Map<string, ReturnType<typeof setTimeout>>();
const comicOcrTitles = new Map<string, string>();

const comicOcrTaskRef = (job: ContentOcrJobResponse) => ({
  taskId: `visual-ocr:${job.job_id}`,
  platform: "mobile" as const,
  sourceId: "mobile:visual-ocr",
  resource: {
    type: "comic" as const,
    id: job.source_id,
    title: comicOcrTitles.get(job.source_id),
  },
});

const hasComicOcrTask = (taskId: string) =>
  getSemanticBackgroundTasks().some((task) => task.id === taskId);

function observeComicOcrJob(job: ContentOcrJobResponse): void {
  for (const listener of comicOcrJobListeners)
    listener({ kind: "job", sourceId: job.source_id, job });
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
  void getMobileClientCache().invalidate(["ocr-result"]);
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

function scheduleComicOcrPoll(sourceId: string): void {
  if (comicOcrPollTimers.has(sourceId)) return;
  const isCurrent = captureOcrRuntime();
  const poll = async () => {
    let nextDelay: number | null = null;
    try {
      assertOcrRuntime(isCurrent);
      const response = await getComicOcrItemJob(sourceId);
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
      if (hasTrackedSource) nextDelay = 5000;
    } finally {
      // Keep ownership while awaiting. A UI read must not create a second loop.
      if (isCurrent()) {
        comicOcrPollTimers.delete(sourceId);
        if (nextDelay !== null)
          comicOcrPollTimers.set(sourceId, setTimeout(poll, nextDelay));
      }
    }
  };
  comicOcrPollTimers.set(sourceId, setTimeout(poll, 2000));
}

export const startComicOcrItemJob = async (
  sourceId: string,
  title?: string,
) => {
  const isCurrent = captureOcrRuntime();
  const job = await contentOcrApi.startItemJob(sourceId, { force: true });
  assertOcrRuntime(isCurrent);
  if (title?.trim()) comicOcrTitles.set(sourceId, title.trim());
  observeComicOcrJob(job);
  if (job.status === "queued" || job.status === "processing") {
    scheduleComicOcrPoll(sourceId);
  }
  return job;
};

export const getComicOcrItemJob = (
  sourceId: string,
  options?: RequestInit,
): Promise<ContentOcrJobStatusResponse> => {
  if (!options && itemOcrRequests.has(sourceId))
    return itemOcrRequests.get(sourceId)!;
  const isCurrent = captureOcrRuntime();
  const request = (async () => {
    const response = await contentOcrApi.getItemJob(sourceId, options);
    assertOcrRuntime(isCurrent, options?.signal);
    if (response.job) {
      observeComicOcrJob(response.job);
      if (
        response.job.status === "queued" ||
        response.job.status === "processing"
      )
        scheduleComicOcrPoll(sourceId);
    } else {
      for (const listener of comicOcrJobListeners)
        listener({ kind: "job", sourceId, job: null });
    }
    return response;
  })().finally(() => {
    if (itemOcrRequests.get(sourceId) === request)
      itemOcrRequests.delete(sourceId);
  });
  if (!options) itemOcrRequests.set(sourceId, request);
  return request;
};

/** Stop comic observation without retiring PDF reads, jobs, or stored results. */
export function resetMobileComicOcrRuntime(): void {
  comicRuntimeEpoch++;
  for (const [key, timer] of pageOcrPollTimers) {
    if (!key.startsWith("comic:")) continue;
    clearTimeout(timer);
    pageOcrPollTimers.delete(key);
  }
  for (const key of pageOcrRequests.keys()) {
    if (key.startsWith("comic:")) pageOcrRequests.delete(key);
  }
  for (const [key, ref] of pageOcrRefs) {
    if (ref.resource.type === "comic") pageOcrRefs.delete(key);
  }
  for (const timer of comicOcrPollTimers.values()) clearTimeout(timer);
  comicOcrPollTimers.clear();
  itemOcrRequests.clear();
  comicOcrTitles.clear();
  for (const task of getSemanticBackgroundTasks()) {
    if (task.activity === "content_ocr" && task.resource?.type === "comic") {
      removeSemanticBackgroundTask(task.id);
    }
  }
  for (const listener of comicOcrJobListeners) listener({ kind: "reset" });
}

export function resetMobileOcrRuntime(): void {
  ocrRuntimeEpoch++;
  for (const timer of pageOcrPollTimers.values()) clearTimeout(timer);
  for (const timer of comicOcrPollTimers.values()) clearTimeout(timer);
  pageOcrPollTimers.clear();
  comicOcrPollTimers.clear();
  pageOcrRequests.clear();
  itemOcrRequests.clear();
  pageOcrRefs.clear();
  comicOcrTitles.clear();
  for (const listener of comicOcrJobListeners) listener({ kind: "reset" });
}

export const fetchComicCatalogWithProgress = async () => {
  const catalog = await listComics();
  const items = Array.isArray(catalog.items) ? catalog.items : [];

  return Promise.all(
    items.map(async (item): Promise<ComicCatalogItemWithProgress> => {
      const itemId = String(item.id || item.filename || "").trim();
      if (!itemId || Number(item.page_count || 0) <= 0) return item;
      const sourceId = getComicSourceId(itemId);
      if (item.progress)
        return { ...item, source_id: item.source_id || sourceId };
      try {
        return {
          ...item,
          source_id: sourceId,
          progress: await getComicProgress(sourceId),
        };
      } catch {
        return { ...item, source_id: sourceId, progress: null };
      }
    }),
  );
};
