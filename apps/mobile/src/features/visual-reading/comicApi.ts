import { apiGet, apiPost, contentProgressApi } from "@lumoralingo/api";
import type { ContentProgressResponse } from "@lumoralingo/api";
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
  source_type: "comic";
  title: string;
  blocks?: ComicPageBlock[];
  metadata?: {
    page_count?: number;
    page_refs?: ComicPageRef[];
  };
}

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

export const getComicProgress = (sourceId: string) =>
  contentProgressApi.getProgress("comic", sourceId);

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
