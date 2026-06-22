import { apiGet, apiPost, contentOcrApi, contentProgressApi } from "@lumoralingo/api";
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

export const getPdfProgress = (sourceId: string) =>
  contentProgressApi.getProgress("pdf", sourceId);

export const getComicOcrStatus = (
  sourceId: string,
  pageIndex: number,
  options?: RequestInit,
) =>
  contentOcrApi.getStatus(
    sourceId,
    { kind: "page", id: String(pageIndex) },
    options,
  );

export const getPdfOcrStatus = getComicOcrStatus;

export const scanComicOcrPage = (
  sourceId: string,
  pageIndex: number,
  options?: RequestInit,
) =>
  contentOcrApi.scan(
    sourceId,
    { kind: "page", id: String(pageIndex), index: pageIndex },
    options,
    { force: true },
  );

export const scanPdfOcrPage = scanComicOcrPage;

export const startComicOcrItemJob = (sourceId: string) =>
  contentOcrApi.startItemJob(sourceId, { force: true });

export const getComicOcrItemJob = (sourceId: string, options?: RequestInit) =>
  contentOcrApi.getItemJob(sourceId, options);

export const fetchComicCatalogWithProgress = async () => {
  const catalog = await listComics();
  const items = Array.isArray(catalog.items) ? catalog.items : [];

  return Promise.all(
    items.map(async (item): Promise<ComicCatalogItemWithProgress> => {
      const itemId = String(item.id || item.filename || "").trim();
      if (!itemId || Number(item.page_count || 0) <= 0) return item;
      const sourceId = getComicSourceId(itemId);
      if (item.progress) return { ...item, source_id: item.source_id || sourceId };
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
