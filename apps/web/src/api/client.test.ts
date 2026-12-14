import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lumoralingo/api", () => ({
  lexicalMasteryApi: { set: vi.fn() },
  vocabularyApi: { getContexts: vi.fn(), getUsages: vi.fn() },
}));

vi.mock("./auth", () => ({
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}));

import { lexicalMasteryApi, vocabularyApi } from "@lumoralingo/api";
import { apiDelete, apiGet } from "./auth";
import {
  deleteVocabularyLookup,
  getVocabularyLookupLogs,
  getWordContexts,
  getWordUsages,
  setLexicalMastery,
} from "./client";

const mockedApiDelete = vi.mocked(apiDelete);
const mockedApiGet = vi.mocked(apiGet);

describe("vocabulary API client", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("loads word contexts and usages through vocabulary endpoints", async () => {
    const query = {
      learningLanguage: "en",
      limit: 5,
      excludeSentence: "Skip this focus sentence.",
      sourceType: "epub",
      sourceId: "epub:book-a:1",
      scope: "current_book",
    } as const;
    await getWordContexts("focus", query);
    await getWordUsages("focus", query);
    expect(vocabularyApi.getContexts).toHaveBeenCalledWith("focus", query);
    expect(vocabularyApi.getUsages).toHaveBeenCalledWith("focus", query);
  });

  it("sends the canonical source when deleting hydrated lookup history", async () => {
    mockedApiDelete.mockResolvedValueOnce({
      status: "deleted",
      deleted_log_id: 42,
      review_item_updated: true,
      review_item_deleted: false,
    });

    await deleteVocabularyLookup(42, "en", " epub:0123456789abcdef@u4:7 ", 4);

    expect(mockedApiDelete).toHaveBeenCalledWith(
      "/api/vocabulary/logs/42?learning_language=en&current_source_id=epub%3A0123456789abcdef%40u4%3A7&current_sentence_index=4",
    );
  });

  it("requests EPUB lookup history across unit-model versions", async () => {
    mockedApiGet.mockResolvedValueOnce([]);

    await getVocabularyLookupLogs(
      "en",
      "epub:0123456789abcdef@u4:7",
      500,
      0,
      "current_book",
    );

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/vocabulary/logs?learning_language=en&limit=500&offset=0&source_id=epub%3A0123456789abcdef%40u4%3A7&scope=current_book",
    );
  });

  it("sets an explicit lexical mastery override", async () => {
    const result = {
      learning_language: "en",
      operation_id: null,
      canonical_text: "focus",
      item_type: "word",
      mastered: true,
    } as const;
    vi.mocked(lexicalMasteryApi.set).mockResolvedValueOnce(result);

    await expect(
      setLexicalMastery({
        learning_language: "en",
        item_type: "word",
        text: "Focus",
        mastered: true,
      }),
    ).resolves.toEqual(result);
    expect(lexicalMasteryApi.set).toHaveBeenCalledWith({
      learning_language: "en",
      item_type: "word",
      text: "Focus",
      mastered: true,
    });
  });
});
