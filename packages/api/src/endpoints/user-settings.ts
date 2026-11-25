import {
  apiDelete,
  apiGet,
  apiPatch,
  authFetch,
  authService,
  type FetchImplementation,
} from "../auth";
import type { components } from "../schema";

export type WordbookSummary = components["schemas"]["WordbookSummary"];
export type WordbookListResponse =
  components["schemas"]["WordbookListResponse"];
export type WordbookImportResponse =
  components["schemas"]["WordbookImportResponse"];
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

export interface LocalWordbooks {
  list(): Promise<WordbookListResponse>;
  active(
    bookId: number,
    lifetimeId: string,
    isActive: boolean,
  ): Promise<{ item: WordbookSummary }>;
  remove(
    bookId: number,
    lifetimeId: string,
  ): Promise<{ status: string; book_id: number }>;
  entries(): Promise<ActiveEntriesResult>;
  ingest(item: WordbookSummary): Promise<void>;
}
let localWordbooks: LocalWordbooks | undefined;
export function bindLocalWordbooks(owner: LocalWordbooks) {
  localWordbooks = owner;
  return () => {
    if (localWordbooks === owner) localWordbooks = undefined;
  };
}

export const userSettingsApi = {
  async getWordbooks() {
    if (localWordbooks) return localWordbooks.list();
    return apiGet("/api/settings/wordbooks") as Promise<WordbookListResponse>;
  },

  async importWordbook(
    file: Blob | NativeUpload,
    filename?: string,
    options: { fetchImplementation?: FetchImplementation } = {},
  ) {
    const current = authService.captureRuntimeGuard(),
      owner = localWordbooks;
    const formData = new FormData();
    const headers: Record<string, string> = { Accept: "application/json" };
    if (file instanceof Blob) {
      formData.append("file", file, filename);
    } else {
      // React Native percent-encodes the display name in Content-Disposition.
      // Leave the picker name and URI untouched and declare that wire encoding.
      formData.append("file", file as any);
      headers["X-Lumora-Wordbook-Filename-Encoding"] = "percent-utf8";
    }
    const response = await authFetch(
      "/api/settings/wordbooks/import",
      {
        method: "POST",
        headers,
        body: formData,
      },
      options.fetchImplementation,
    );
    if (!response.ok) {
      throw new Error(
        await responseError(response, "Failed to import Wordbook"),
      );
    }
    const result = (await response.json()) as WordbookImportResponse;
    if (!current()) throw new Error("wordbook_runtime_retired");
    if (owner === localWordbooks) await owner?.ingest(result.item);
    return result;
  },

  async setWordbookActive(
    bookId: number,
    lifetimeId: string,
    isActive: boolean,
  ) {
    if (localWordbooks)
      return localWordbooks.active(bookId, lifetimeId, isActive);
    return apiPatch(`/api/settings/wordbooks/${bookId}/active`, {
      book_lifetime_id: lifetimeId,
      is_active: isActive,
    }) as Promise<{ item: WordbookSummary }>;
  },

  async deleteWordbook(bookId: number, lifetimeId: string) {
    if (localWordbooks) return localWordbooks.remove(bookId, lifetimeId);
    return apiDelete(
      `/api/settings/wordbooks/${bookId}?book_lifetime_id=${encodeURIComponent(lifetimeId)}`,
    ) as Promise<{
      status: string;
      book_id: number;
    }>;
  },

  async getActiveWordbookEntries(
    etag?: string | null,
  ): Promise<ActiveEntriesResult> {
    if (localWordbooks) return localWordbooks.entries();
    const response = await authFetch("/api/settings/wordbooks/active-entries", {
      headers: etag ? { "If-None-Match": etag } : undefined,
    });
    if (response.status === 304) {
      return {
        notModified: true,
        etag: response.headers.get("ETag") || etag || null,
      };
    }
    if (!response.ok) {
      throw new Error(
        await responseError(response, "Failed to load active Wordbook entries"),
      );
    }
    return {
      notModified: false,
      etag: response.headers.get("ETag"),
      snapshot: (await response.json()) as WordbookActiveEntriesResponse,
    };
  },
};
