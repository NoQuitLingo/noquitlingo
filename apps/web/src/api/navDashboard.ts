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

export const getContinueItems = async () => {
  return apiGet("/api/content/continue");
};

export const getDiscoverSources = async () => {
  return apiGet("/api/discover/sources");
};

export const getPodcastFeeds = async () => {
  return apiGet("/api/podcast/feeds");
};

export const getSubscriptionShelf = async (subscriptionId: number) => {
  return apiGet(`/api/subscriptions/${subscriptionId}/shelf`);
};

export const getEpubUnitsWithStatus = async (bookId: string) => {
  return apiGet(
    `/api/content/units/epub/${encodeURIComponent(bookId)}/with-status`,
  );
};
