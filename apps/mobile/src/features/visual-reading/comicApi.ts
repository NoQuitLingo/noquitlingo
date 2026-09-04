import {
  apiGet,
  apiPost,
  contentOcrApi,
  contentProgressApi,
} from "@lumoralingo/api";
import {
  getSemanticBackgroundTasks,
  visualActivity,
} from "@lumoralingo/shared/current-activity";
import type {
  ContentOcrJobResponse,
  ContentOcrJobStatusResponse,
  ContentOcrResponse,
  ContentOcrResult,
  ContentOcrRegion,
  ContentProgressResponse,
} from "@lumoralingo/api";
import { getComicSourceId } from "./comicReaderState";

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

export const getComicProgress = (sourceId: string) =>
  contentProgressApi.getProgress("comic", sourceId);

export const getPdfProgress = (sourceId: string, documentRevision?: string) =>
  contentProgressApi.getProgress("pdf", sourceId, documentRevision);

type PageOcrResourceType = "comic" | "pdf";
type PageOcrActivityRef = {
  taskId: string;
  platform: "mobile";
  sourceId: string;
  resource: { type: PageOcrResourceType; id: string };
};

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
  const poll = async () => {
    pageOcrPollTimers.delete(key);
    const activityRef = pageOcrRefs.get(key);
    if (!activityRef || !hasPageOcrTask(activityRef.taskId)) return;
    try {
      const target = { kind: "page" as const, id: String(pageIndex) };
      const response = documentRevision
        ? await contentOcrApi.getStatus(sourceId, target, undefined, {
            documentRevision,
          })
        : await contentOcrApi.getStatus(sourceId, target);
      observePageOcr(key, response);
      if (hasPageOcrTask(activityRef.taskId)) {
        pageOcrPollTimers.set(key, setTimeout(poll, 1500));
      }
    } catch {
      if (hasPageOcrTask(activityRef.taskId)) {
        pageOcrPollTimers.set(key, setTimeout(poll, 5000));
      }
    }
  };
  pageOcrPollTimers.set(key, setTimeout(poll, 1000));
}

async function getPageOcrStatus(
  resourceType: PageOcrResourceType,
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
  options?: RequestInit,
) {
  const target = { kind: "page" as const, id: String(pageIndex) };
  const response = documentRevision
    ? await contentOcrApi.getStatus(sourceId, target, options, {
        documentRevision,
      })
    : await contentOcrApi.getStatus(sourceId, target, options);
  observePageOcr(
    pageOcrKey(resourceType, sourceId, pageIndex, documentRevision),
    response,
  );
  return response;
}

async function scanPageOcr(
  resourceType: PageOcrResourceType,
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
  options?: RequestInit,
) {
  const response = await contentOcrApi.scan(
    sourceId,
    { kind: "page", id: String(pageIndex), index: pageIndex },
    options,
    {
      force: true,
      ...(documentRevision ? { documentRevision } : {}),
    },
  );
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
  }
  return response;
}

export const getComicOcrStatus = (
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
  options?: RequestInit,
) => getPageOcrStatus("comic", sourceId, pageIndex, documentRevision, options);

export const getPdfOcrStatus = (
  sourceId: string,
  pageIndex: number,
  documentRevision?: string,
  options?: RequestInit,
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
  const poll = async () => {
    comicOcrPollTimers.delete(sourceId);
    try {
      const response = await contentOcrApi.getItemJob(sourceId);
      if (response.job) observeComicOcrJob(response.job);
      if (
        response.job &&
        (response.job.status === "queued" ||
          response.job.status === "processing") &&
        hasComicOcrTask(`visual-ocr:${response.job.job_id}`)
      ) {
        comicOcrPollTimers.set(sourceId, setTimeout(poll, 2000));
      }
    } catch {
      const hasTrackedSource = getSemanticBackgroundTasks().some(
        (task) => task.domain === "visual" && task.resource.id === sourceId,
      );
      if (hasTrackedSource) {
        comicOcrPollTimers.set(sourceId, setTimeout(poll, 5000));
      }
    }
  };
  comicOcrPollTimers.set(sourceId, setTimeout(poll, 2000));
}

export const startComicOcrItemJob = async (
  sourceId: string,
  title?: string,
) => {
  const job = await contentOcrApi.startItemJob(sourceId, { force: true });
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
  const response = await contentOcrApi.getItemJob(sourceId, options);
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
