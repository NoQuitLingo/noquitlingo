import { authFetch } from "../auth";

export interface HighlightEntries {
  words: string[];
  phrases: string[];
}

export interface HighlightStateResponse {
  schema_version: 2;
  revision: string;
  generated_at: string;
  wordbook: HighlightEntries;
  unfamiliar: HighlightEntries;
  mastered: HighlightEntries;
}

export interface HighlightStateResult {
  notModified: boolean;
  etag: string | null;
  snapshot?: HighlightStateResponse;
}

const isHighlightEntries = (value: unknown): value is HighlightEntries => {
  if (!value || typeof value !== "object") return false;
  const entries = value as Partial<HighlightEntries>;
  return (
    Array.isArray(entries.words) &&
    entries.words.every((item) => typeof item === "string") &&
    Array.isArray(entries.phrases) &&
    entries.phrases.every((item) => typeof item === "string")
  );
};

export function parseHighlightStateResponse(
  value: unknown,
): HighlightStateResponse {
  if (!value || typeof value !== "object") {
    throw new Error("Highlight state response is invalid.");
  }
  const snapshot = value as Partial<HighlightStateResponse>;
  if (
    snapshot.schema_version !== 2 ||
    typeof snapshot.revision !== "string" ||
    !snapshot.revision.startsWith("v2:sha256:") ||
    typeof snapshot.generated_at !== "string" ||
    !isHighlightEntries(snapshot.wordbook) ||
    !isHighlightEntries(snapshot.unfamiliar) ||
    !isHighlightEntries(snapshot.mastered)
  ) {
    throw new Error("Highlight state schema version is unsupported.");
  }
  return snapshot as HighlightStateResponse;
}

let localHighlights: (() => Promise<HighlightStateResult>) | undefined;
export function bindLocalHighlights(
  reader: NonNullable<typeof localHighlights>,
) {
  localHighlights = reader;
  return () => {
    if (localHighlights === reader) localHighlights = undefined;
  };
}

export const highlightStateApi = {
  async get(etag?: string | null): Promise<HighlightStateResult> {
    if (localHighlights) return localHighlights();
    return highlightStateApi.fetchRemote(etag);
  },
  async fetchRemote(
    etag?: string | null,
    signal?: AbortSignal,
  ): Promise<HighlightStateResult> {
    const response = await authFetch("/api/learning/highlight-state", {
      signal,
      headers: etag ? { "If-None-Match": etag } : undefined,
    });
    const responseEtag = response.headers.get("ETag") || etag || null;
    if (response.status === 304) {
      return { notModified: true, etag: responseEtag };
    }
    if (!response.ok) {
      throw new Error(`Failed to load highlight state (${response.status})`);
    }
    return {
      notModified: false,
      etag: responseEtag,
      snapshot: parseHighlightStateResponse(await response.json()),
    };
  },
};

export const getHighlightState = highlightStateApi.get;
