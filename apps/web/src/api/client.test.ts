import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@lumoralingo/api", () => ({
  lexicalMasteryApi: { set: vi.fn() },
}));

vi.mock("./auth", () => ({
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  apiPut: vi.fn(),
}));

import { lexicalMasteryApi } from "@lumoralingo/api";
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
    mockedApiGet.mockResolvedValue([]);

    await getWordContexts("focus", {
      limit: 5,
      excludeSentence: "Skip this focus sentence.",
      sourceType: "epub",
      sourceId: "epub:book-a:1",
      scope: "current_book",
    });
    await getWordUsages("focus", {
      limit: 10,
      sourceType: "podcast",
    });

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/vocabulary/contexts?word=focus&limit=5&exclude_sentence=Skip+this+focus+sentence.&source_type=epub&source_id=epub%3Abook-a%3A1&scope=current_book",
    );
    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/vocabulary/usages?word=focus&limit=10&source_type=podcast",
    );
  });

  it("sends the canonical source when deleting hydrated lookup history", async () => {
    mockedApiDelete.mockResolvedValueOnce({
      status: "deleted",
      deleted_log_id: 42,
      review_item_updated: true,
      review_item_deleted: false,
    });

    await deleteVocabularyLookup(42, " epub:0123456789abcdef@u4:7 ", 4);

    expect(mockedApiDelete).toHaveBeenCalledWith(
      "/api/vocabulary/logs/42?current_source_id=epub%3A0123456789abcdef%40u4%3A7&current_sentence_index=4",
    );
  });

  it("requests EPUB lookup history across unit-model versions", async () => {
    mockedApiGet.mockResolvedValueOnce([]);

    await getVocabularyLookupLogs(
      "epub:0123456789abcdef@u4:7",
      500,
      0,
      "current_book",
    );

    expect(mockedApiGet).toHaveBeenCalledWith(
      "/api/vocabulary/logs?limit=500&offset=0&source_id=epub%3A0123456789abcdef%40u4%3A7&scope=current_book",
    );
  });

  it("sets an explicit lexical mastery override", async () => {
    const result = {
      canonical_text: "focus",
      item_type: "word",
      mastered: true,
    } as const;
    vi.mocked(lexicalMasteryApi.set).mockResolvedValueOnce(result);

    await expect(
      setLexicalMastery({ text: "Focus", mastered: true }),
    ).resolves.toEqual(result);
    expect(lexicalMasteryApi.set).toHaveBeenCalledWith({
      text: "Focus",
      mastered: true,
    });
  });
});
