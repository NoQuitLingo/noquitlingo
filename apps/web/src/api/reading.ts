import { apiGet } from "./auth";

export const getEpubCatalog = async () => {
  return apiGet("/api/content/catalog/epub");
};

export const getCalibrationLevel = async () => {
  return apiGet("/api/proficiency/calibration/level");
};

export const getEpubUnitsWithStatus = async (itemId: string) => {
  return apiGet(
    `/api/content/units/epub/${encodeURIComponent(itemId)}/with-status`,
  );
};

export const getReadingBundle = async (sourceId: string, query: string) => {
  return apiGet(
    `/api/content/bundle?source_id=${encodeURIComponent(sourceId)}${query}`,
  );
};
