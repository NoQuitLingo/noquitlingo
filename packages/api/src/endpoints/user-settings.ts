import { apiDelete, apiGet, apiPatch, authFetch } from "../auth";
import type { components } from "../schema";

export type WordbookSummary = components["schemas"]["WordbookSummary"];
export type WordbookListResponse = components["schemas"]["WordbookListResponse"];
export type WordbookImportResponse = components["schemas"]["WordbookImportResponse"];
export type WordbookActiveEntriesResponse =
  components["schemas"]["WordbookActiveEntriesResponse"];

export interface ActiveEntriesResult {
  notModified: boolean;
  etag: string | null;
  snapshot?: WordbookActiveEntriesResponse;
}

type NativeUpload = { uri: string; name: string; type: string };

const responseError = async (response: Response, fallback: string) => {
  const payload = await response.json().catch(() => null);
  const detail = payload?.detail;
  if (typeof detail === "string") return detail;
  if (detail && typeof detail.message === "string") return detail.message;
  return fallback;
};

export const userSettingsApi = {
  async getWordbooks() {
    return apiGet("/api/settings/wordbooks") as Promise<WordbookListResponse>;
  },

  async importWordbook(file: Blob | NativeUpload, filename?: string) {
    const formData = new FormData();
    if (file instanceof Blob) {
      formData.append("file", file, filename);
    } else {
      formData.append("file", file as any);
    }
    const response = await authFetch("/api/settings/wordbooks/import", {
      method: "POST",
      headers: { Accept: "application/json" },
      body: formData,
    });
    if (!response.ok) {
      throw new Error(await responseError(response, "Failed to import Wordbook"));
    }
    return response.json() as Promise<WordbookImportResponse>;
  },

  async setWordbookActive(bookId: number, isActive: boolean) {
    return apiPatch(`/api/settings/wordbooks/${bookId}/active`, {
      is_active: isActive,
    }) as Promise<{ item: WordbookSummary }>;
  },

  async deleteWordbook(bookId: number) {
    return apiDelete(`/api/settings/wordbooks/${bookId}`) as Promise<{
      status: string;
      book_id: number;
    }>;
  },

  async getActiveWordbookEntries(etag?: string | null): Promise<ActiveEntriesResult> {
    const response = await authFetch("/api/settings/wordbooks/active-entries", {
      headers: etag ? { "If-None-Match": etag } : undefined,
    });
    if (response.status === 304) {
      return { notModified: true, etag: response.headers.get("ETag") || etag || null };
    }
    if (!response.ok) {
      throw new Error(await responseError(response, "Failed to load active Wordbook entries"));
    }
    return {
      notModified: false,
      etag: response.headers.get("ETag"),
      snapshot: (await response.json()) as WordbookActiveEntriesResponse,
    };
  },
};
