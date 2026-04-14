import { apiDelete, apiGet, apiPatch, apiPost, authFetch } from "../auth";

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

export const userSettingsApi = {
  async getWordbooks() {
    return apiGet("/api/settings/wordbooks") as Promise<WordbookListResponse>;
  },

  async createWordbook(name: string) {
    return apiPost("/api/settings/wordbooks", {
      name,
    }) as Promise<{ item: WordbookSummary }>;
  },

  async importWordsToWordbook(
    bookId: number,
    fileUri: string,
    fileName = "wordbook.txt",
    mimeType = "text/plain",
  ) {
    const formData = new FormData();
    formData.append("file", {
      uri: fileUri,
      name: fileName,
      type: mimeType,
    } as any);

    const response = await authFetch(
      `/api/settings/wordbooks/${bookId}/import`,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
        },
        body: formData,
      },
    );

    if (!response.ok) {
      const text = await response.text();
      throw new Error(text || "Failed to import wordbook");
    }

    return response.json() as Promise<WordbookImportResponse>;
  },

  async setActiveWordbooks(bookIds: number[]) {
    return apiPatch("/api/settings/wordbooks/active", {
      book_ids: bookIds,
    }) as Promise<{ active_book_ids: number[] }>;
  },

  async deleteWordbook(bookId: number) {
    return apiDelete(`/api/settings/wordbooks/${bookId}`) as Promise<{
      status: string;
      book_id: number;
    }>;
  },

  async getActiveWordbookWords() {
    return apiGet(
      "/api/settings/wordbooks/active-words",
    ) as Promise<WordbookActiveWordsResponse>;
  },
};
