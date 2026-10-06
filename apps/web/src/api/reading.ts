import { apiGet, apiPut } from "./auth";
import { readingApi } from "@lumoralingo/api";

export const getEpubCatalog = async () => {
  return apiGet("/api/content/catalog/epub");
};

export const getEpubUnitsWithStatus = async (
  itemId: string,
  options?: { limit?: number; offset?: number },
) => {
  return readingApi.getArticlesWithStatus(itemId, {
    ...options,
    mode: "reading",
  });
};

type ReadingBundleOptions = {
  includeSentences?: boolean;
};

export const getReadingBundle = async (
  sourceId: string,
  options: string | ReadingBundleOptions = "",
) => {
  if (typeof options === "string") {
    return apiGet(
      `/api/content/bundle?source_id=${encodeURIComponent(sourceId)}${options}`,
    );
  }

  const params = new URLSearchParams({ source_id: sourceId });
  if (options.includeSentences === false) {
    params.set("include_sentences", "false");
  }
  return apiGet(`/api/content/bundle?${params.toString()}`);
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
