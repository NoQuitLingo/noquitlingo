import { apiGet } from "./auth";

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
  return apiGet("/api/content/continue");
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
  return apiGet(`/api/content/source-summary${suffix}`);
};

export const getPodcastFeeds = async () => {
  return apiGet("/api/podcast/feeds");
};

export const getEpubUnitsWithStatus = async (bookId: string) => {
  const params = new URLSearchParams({ item_id: bookId, include_status: "true" });
  return apiGet(`/api/content/units/epub?${params.toString()}`);
};
