import { apiGet, apiPut } from "./auth";

export const getEpubCatalog = async () => {
  return apiGet("/api/content/catalog/epub");
};

export const getCalibrationLevel = async () => {
  return apiGet("/api/proficiency/calibration/level");
};

export const getEpubUnitsWithStatus = async (itemId: string) => {
  const params = new URLSearchParams({ item_id: itemId, include_status: "true" });
  return apiGet(`/api/content/units/epub?${params.toString()}`);
};

export const getReadingBundle = async (sourceId: string, query: string) => {
  return apiGet(
    `/api/content/bundle?source_id=${encodeURIComponent(sourceId)}${query}`,
  );
};

export const markReadingUnitCompleted = async ({
  sourceId,
  anchorKind,
  total,
}: {
  sourceId: string;
  anchorKind: "sentence" | "page";
  total: number;
}) => {
  return apiPut("/api/content/progress", {
    source_type: "epub",
    source_id: sourceId,
    anchor: {
      kind: anchorKind,
      index: Math.max(0, Math.floor(total) - 1),
    },
  });
};
