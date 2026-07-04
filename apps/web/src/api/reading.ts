import { apiGet, apiPost, apiPut } from "./auth";

export const getEpubCatalog = async () => {
  return apiGet("/api/content/catalog/epub");
};

export const getPlainTextCatalog = async () => {
  return apiGet("/api/content/catalog/plain_text");
};

export const getEpubUnitsWithStatus = async (
  itemId: string,
  options?: { limit?: number; offset?: number },
) => {
  const params = new URLSearchParams({
    item_id: itemId,
    include_status: "true",
    mode: "reading",
  });
  if (typeof options?.limit === "number") {
    params.set("limit", String(options.limit));
  }
  if (typeof options?.offset === "number") {
    params.set("offset", String(options.offset));
  }
  return apiGet(`/api/content/units/epub?${params.toString()}`);
};

export const getPlainTextUnitsWithStatus = async (
  itemId: string,
  options?: { limit?: number; offset?: number },
) => {
  const params = new URLSearchParams({
    item_id: itemId,
    include_status: "true",
    mode: "reading",
  });
  if (typeof options?.limit === "number") {
    params.set("limit", String(options.limit));
  }
  if (typeof options?.offset === "number") {
    params.set("offset", String(options.offset));
  }
  return apiGet(`/api/content/units/plain_text?${params.toString()}`);
};

export const importPlainTextContent = async (request: {
  title: string;
  text: string;
  fileName?: string;
  mimeType?: string;
}) => {
  return apiPost("/api/content/plain-text/import", request);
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
