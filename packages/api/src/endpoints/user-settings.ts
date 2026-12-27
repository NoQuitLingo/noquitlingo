import {
  apiDelete,
  apiGet,
  apiPatch,
  authFetch,
  authService,
  type FetchImplementation,
} from "../auth";
import type { components } from "../schema";
import {
  DEFAULT_LEARNING_LANGUAGE,
  isLearningLanguage,
  resolveContentLanguage,
  resolveLanguageContext,
  type LearningLanguage,
} from "@noquitlingo/language-core";

function requireLanguage(language: LearningLanguage) {
  if (!isLearningLanguage(language))
    throw new Error("wordbook_language_invalid");
  return language;
}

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
  list(language: LearningLanguage): Promise<WordbookListResponse>;
  active(
    bookId: number,
    lifetimeId: string,
    isActive: boolean,
    language: LearningLanguage,
  ): Promise<{ item: WordbookSummary }>;
  remove(
    bookId: number,
    lifetimeId: string,
    language: LearningLanguage,
  ): Promise<{ status: string; book_id: number }>;
  entries(language: LearningLanguage): Promise<ActiveEntriesResult>;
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
  async getWordbooks(
    learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
  ) {
    const language = requireLanguage(learningLanguage);
    if (localWordbooks) return localWordbooks.list(language);
    const result = await apiGet<WordbookListResponse>(
      `/api/settings/wordbooks?learning_language=${language}`,
    );
    if (
      result.learning_language !== language ||
      !Array.isArray(result.items) ||
      result.items.some((item) => item.learning_language !== language)
    )
      throw new Error("wordbook_list_invalid");
    return result;
  },

  async importWordbook(
    file: Blob | NativeUpload,
    filename?: string,
    options: {
      fetchImplementation?: FetchImplementation;
      learningLanguage?: LearningLanguage;
      contentLanguage?: string | null;
    } = {},
  ) {
    const current = authService.captureRuntimeGuard(),
      owner = localWordbooks;
    const { learningLanguage, contentLanguage } = options;
    // Classify the file once, never its individual entries. URI uploads keep
    // their original grants; native pickers can supply their captured decision.
    const sample =
      !contentLanguage &&
      file instanceof Blob &&
      typeof file.text === "function"
        ? await file.slice(0, 8192).text()
        : undefined;
    if (!current()) throw new Error("wordbook_runtime_retired");
    const decision = resolveContentLanguage({
      rawTag: contentLanguage,
      text: sample,
    });
    const context = resolveLanguageContext({
      contentLanguage: decision.contentLanguage,
      defaultLanguage: learningLanguage,
    });
    const language = context.learningLanguage;
    if (
      !language ||
      (learningLanguage !== undefined && language !== learningLanguage)
    )
      throw new Error("wordbook_language_invalid");
    const formData = new FormData();
    formData.append("learning_language", language);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (file instanceof Blob) {
      formData.append("file", file, filename);
    } else {
      // React Native percent-encodes the display name in Content-Disposition.
      // Leave the picker name and URI untouched and declare that wire encoding.
      formData.append("file", file as any);
      headers["X-NoQuitLingo-Wordbook-Filename-Encoding"] = "percent-utf8";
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
    if (
      result?.item?.learning_language !== language ||
      !Number.isSafeInteger(result.item.id) ||
      !result.item.lifetime_id
    )
      throw new Error("wordbook_import_invalid");
    if (owner === localWordbooks) await owner?.ingest(result.item);
    return result;
  },

  async setWordbookActive(
    bookId: number,
    lifetimeId: string,
    isActive: boolean,
    learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
  ) {
    const language = requireLanguage(learningLanguage);
    if (localWordbooks)
      return localWordbooks.active(bookId, lifetimeId, isActive, language);
    const result = await apiPatch<{ item: WordbookSummary }>(
      `/api/settings/wordbooks/${bookId}/active`,
      {
        learning_language: language,
        book_lifetime_id: lifetimeId,
        is_active: isActive,
      },
    );
    if (
      result?.item?.learning_language !== language ||
      result.item.id !== bookId ||
      result.item.lifetime_id !== lifetimeId ||
      result.item.is_active !== isActive
    )
      throw new Error("wordbook_edit_invalid");
    return result;
  },

  async deleteWordbook(
    bookId: number,
    lifetimeId: string,
    learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
  ) {
    const language = requireLanguage(learningLanguage);
    if (localWordbooks)
      return localWordbooks.remove(bookId, lifetimeId, language);
    const result = await apiDelete<
      components["schemas"]["WordbookDeleteResponse"]
    >(
      `/api/settings/wordbooks/${bookId}?book_lifetime_id=${encodeURIComponent(lifetimeId)}&learning_language=${language}`,
    );
    if (
      result?.learning_language !== language ||
      result.book_id !== bookId ||
      result.book_lifetime_id !== lifetimeId ||
      result.status !== "ok"
    )
      throw new Error("wordbook_delete_invalid");
    return result;
  },

  async getActiveWordbookEntries(
    etag?: string | null,
    learningLanguage: LearningLanguage = DEFAULT_LEARNING_LANGUAGE,
  ): Promise<ActiveEntriesResult> {
    const language = requireLanguage(learningLanguage);
    if (localWordbooks) return localWordbooks.entries(language);
    const response = await authFetch(
      `/api/settings/wordbooks/active-entries?learning_language=${language}`,
      {
        headers: etag ? { "If-None-Match": etag } : undefined,
      },
    );
    if (
      response.status === 304 &&
      etag &&
      (!response.headers.has("ETag") || response.headers.get("ETag") === etag)
    ) {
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
    const snapshot: WordbookActiveEntriesResponse = await response.json();
    if (
      snapshot?.learning_language !== language ||
      !Array.isArray(snapshot.words) ||
      !Array.isArray(snapshot.phrases) ||
      snapshot.total !== snapshot.words.length + snapshot.phrases.length
    )
      throw new Error("wordbook_entries_invalid");
    return {
      notModified: false,
      etag: response.headers.get("ETag"),
      snapshot,
    };
  },
};
