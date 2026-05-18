import { apiGet } from "./auth";

export const getSubscriptions = async () => {
  return apiGet("/api/subscriptions");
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
  return apiGet("/api/content/continue");
};

export const getPracticeToday = async () => {
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const params = new URLSearchParams({ timezone });
  return apiGet(`/api/practice/today?${params.toString()}`);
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

export const getDiscoverSources = async () => {
  return apiGet("/api/discover/sources");
};

export const getPodcastFeeds = async () => {
  return apiGet("/api/podcast/feeds");
};

export const getSubscriptionShelf = async (
  subscriptionId: number,
  options?: { includeCover?: boolean },
) => {
  const query =
    options?.includeCover === true
      ? "?include_cover=true"
      : options?.includeCover === false
        ? "?include_cover=false"
        : "";
  return apiGet(`/api/subscriptions/${subscriptionId}/shelf${query}`);
};

export const getEpubUnitsWithStatus = async (bookId: string) => {
  const params = new URLSearchParams({ item_id: bookId, include_status: "true" });
  return apiGet(`/api/content/units/epub?${params.toString()}`);
};
