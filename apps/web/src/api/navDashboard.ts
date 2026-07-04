import { apiGet } from "./auth";

type SourceSummaryCollectionId =
  | "reading"
  | "podcast"
  | "audiobook"
  | "visual-reading";

type SourceSummaryPreviewItem = {
  id: string;
  source_type: string;
  item_id: string;
  title: string;
  subtitle?: string | null;
  cover_url?: string | null;
  thumbnail_url?: string | null;
  summary?: string | null;
  stat?: string | null;
};

type SourceSummaryResponse = {
  schema_version: string;
  collections: Record<
    SourceSummaryCollectionId,
    { count: number; previews: SourceSummaryPreviewItem[] }
  >;
};

type ContinueItem = {
  id: string;
  source_type: "epub" | "pdf" | "podcast" | "audiobook" | "comic";
  content_id: string;
  source_id?: string;
  mode:
    | "reading"
    | "sentence_study"
    | "podcast_normal"
    | "podcast_intensive"
    | "audiobook_casual"
    | "audiobook_timeline"
    | "visual_reading";
  title: string;
  subtitle?: string;
  chapter_title?: string | null;
  cover_image_url?: string | null;
  progress_percent?: number | null;
  native_progress_label?: string | null;
  updated_at?: string | null;
  path: string;
  source_collection_id?: SourceSummaryCollectionId;
  source_card_id?: string;
};

export const getDownloads = async () => {
  return apiGet("/api/downloads");
};

export const getEpubCatalog = async () => {
  return apiGet("/api/content/catalog/epub");
};

export const getComicCatalog = async () => {
  return apiGet("/api/content/catalog/comic");
};

export const getContinueItems = async () => {
  return apiGet("/api/content/continue") as Promise<{ items: ContinueItem[] }>;
};

export const getSourceSummary = async (options?: {
  collection?: string;
  previewLimit?: number;
}) => {
  const params = new URLSearchParams();
  if (options?.collection) params.set("collection", options.collection);
  if (typeof options?.previewLimit === "number") {
    params.set("preview_limit", String(options.previewLimit));
  }
  const suffix = params.toString() ? `?${params.toString()}` : "";
  return apiGet(`/api/content/source-summary${suffix}`) as Promise<SourceSummaryResponse>;
};

export const getPodcastFeeds = async () => {
  return apiGet("/api/podcast/feeds");
};

export const getEpubUnitsWithStatus = async (bookId: string) => {
  const params = new URLSearchParams({ item_id: bookId, include_status: "true" });
  return apiGet(`/api/content/units/epub?${params.toString()}`);
};
