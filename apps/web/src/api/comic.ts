import { buildVisualReadingActivityRequest } from "@lumoralingo/shared";
import {
  getSemanticBackgroundTasks,
  visualActivity,
} from "@lumoralingo/shared/current-activity";

import { getActivityPlatform } from "../currentActivity/platform";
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

type ComicPageOcrActivityRef = {
  taskId: string;
  platform: ReturnType<typeof getActivityPlatform>;
  sourceId: string;
  resource: { type: "comic"; id: string };
};

const comicPageOcrRefs = new Map<string, ComicPageOcrActivityRef>();
const comicPageOcrPollTimers = new Map<string, ReturnType<typeof setTimeout>>();
const comicPageOcrKey = (sourceId: string, pageIndex: number) =>
  `${sourceId}:${pageIndex}`;

async function fetchComicOcrStatus(
  sourceId: string,
  pageIndex: number,
  options?: RequestInit,
): Promise<ContentOcrResponse> {
  return apiGet(
    `/api/content/ocr?source_id=${encodeURIComponent(
      sourceId,
    )}&target_kind=page&target_id=${encodeURIComponent(String(pageIndex))}`,
    options,
  ) as Promise<ContentOcrResponse>;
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

function scheduleComicPageOcrPoll(sourceId: string, pageIndex: number): void {
  const key = comicPageOcrKey(sourceId, pageIndex);
  if (comicPageOcrPollTimers.has(key)) return;
  const poll = async () => {
    comicPageOcrPollTimers.delete(key);
    const activityRef = comicPageOcrRefs.get(key);
    if (!activityRef || !hasComicOcrTask(activityRef.taskId)) return;
    try {
      const response = await fetchComicOcrStatus(sourceId, pageIndex);
      observeComicPageOcr(key, response);
      if (hasComicOcrTask(activityRef.taskId)) {
        comicPageOcrPollTimers.set(key, setTimeout(poll, 1500));
      }
    } catch {
      if (hasComicOcrTask(activityRef.taskId)) {
        comicPageOcrPollTimers.set(key, setTimeout(poll, 5000));
      }
    }
  };
  comicPageOcrPollTimers.set(key, setTimeout(poll, 1000));
}

export const getComicOcrStatus = async (
  sourceId: string,
  pageIndex: number,
  options?: RequestInit,
) => {
  const response = await fetchComicOcrStatus(sourceId, pageIndex, options);
  observeComicPageOcr(comicPageOcrKey(sourceId, pageIndex), response);
  return response;
};

export const scanComicOcrPage = async (
  sourceId: string,
  pageIndex: number,
  options?: RequestInit,
) => {
  const response = (await apiPost(
    "/api/content/ocr/scan",
    {
      source_id: sourceId,
      target: { kind: "page", id: String(pageIndex), index: pageIndex },
      trigger: "manual_current_target",
      force: true,
    },
    options,
  )) as ContentOcrResponse;
  const key = comicPageOcrKey(sourceId, pageIndex);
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
    scheduleComicPageOcrPoll(sourceId, pageIndex);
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
  if (comicOcrPollTimers.has(sourceId)) return;
  const poll = async () => {
    comicOcrPollTimers.delete(sourceId);
    try {
      const response = await fetchComicOcrItemJob(sourceId);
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
  const job = (await apiPost("/api/content/ocr/jobs", {
    source_id: sourceId,
    scope: "item",
    trigger: "manual_item_batch",
    force: true,
  })) as ContentOcrJobResponse;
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
  const response = await fetchComicOcrItemJob(sourceId, options);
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
