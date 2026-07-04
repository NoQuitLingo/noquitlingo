import { apiDelete, apiGet, apiPatch, apiPost, authFetch } from "./auth";

export interface WordbookSummary {
  id: number;
  name: string;
  is_active: boolean;
  word_count: number;
  created_at: string;
  updated_at: string;
}

export interface WordbookListResponse {
  items: WordbookSummary[];
}

export interface WordbookImportResponse {
  book_id: number;
  imported_count: number;
  total_count: number;
}

export interface WordbookActiveWordsResponse {
  words: string[];
  total: number;
}

export function parseWordbookFileText(text: string): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const raw of text.split(/[\n\r,;\t]+/)) {
    const word = raw.trim().replace(/\s+/g, " ").toLowerCase();
    if (!word || seen.has(word)) {
      continue;
    }
    seen.add(word);
    words.push(word);
  }
  return words;
}

export const getWordbooks = async () => {
  return apiGet("/api/settings/wordbooks") as Promise<WordbookListResponse>;
};

export const createWordbook = async (name: string) => {
  return apiPost("/api/settings/wordbooks", {
    name,
  }) as Promise<{ item: WordbookSummary }>;
};

export const importWordsToWordbook = async (bookId: number, file: File) => {
  const formData = new FormData();
  formData.append("file", file);

  const response = await authFetch(`/api/settings/wordbooks/${bookId}/import`, {
    method: "POST",
    body: formData,
  });

  if (!response.ok) {
    const error = await response
      .json()
      .catch(() => ({ detail: "Import failed" }));
    if (typeof error?.detail === "string") {
      throw new Error(error.detail);
    }
    throw new Error("Import failed");
  }

  return response.json() as Promise<WordbookImportResponse>;
};

export const setActiveWordbooks = async (bookIds: number[]) => {
  return apiPatch("/api/settings/wordbooks/active", {
    book_ids: bookIds,
  }) as Promise<{ active_book_ids: number[] }>;
};

export const deleteWordbook = async (bookId: number) => {
  return apiDelete(`/api/settings/wordbooks/${bookId}`) as Promise<{
    status: string;
    book_id: number;
  }>;
};

export const getActiveWordbookWords = async () => {
  return apiGet(
    "/api/settings/wordbooks/active-words",
  ) as Promise<WordbookActiveWordsResponse>;
};
