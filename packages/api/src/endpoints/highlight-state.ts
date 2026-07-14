import { apiGet, authFetch } from "../auth";

export interface HighlightEntries {
  words: string[];
  phrases: string[];
}

export interface HighlightStateResponse {
  schema_version: number;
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

export const highlightStateApi = {
  async get(etag?: string | null): Promise<HighlightStateResult> {
    const response = await authFetch("/api/learning/highlight-state", {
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
      snapshot: (await response.json()) as HighlightStateResponse,
    };
  },
};

export const getHighlightState = highlightStateApi.get;
