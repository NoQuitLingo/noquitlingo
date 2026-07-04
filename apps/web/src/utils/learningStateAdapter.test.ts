import { beforeEach, describe, expect, it, vi } from "vitest";

const { authMock } = vi.hoisted(() => ({
  authMock: {
    apiDelete: vi.fn(),
    apiGet: vi.fn(),
    apiPost: vi.fn(),
    apiPut: vi.fn(),
  },
}));

vi.mock("../api/auth", () => authMock);

import {
  createReviewItem,
  getReviewQueue,
  getUnfamiliarItems,
  logVocabularyLookup,
  updateWordProficiency,
} from "./learningStateAdapter";

describe("learningStateAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the sidecar learning APIs regardless of Local-Only settings", async () => {
    const settings = { desktopRuntimeMode: "local-only" as const };
    authMock.apiPost
      .mockResolvedValueOnce({ status: "logged", id: 3 })
      .mockResolvedValueOnce({
        id: 2,
        next_review_at: "2026-07-03T00:00:00.000Z",
      });
    authMock.apiGet
      .mockResolvedValueOnce({
        items: [],
        total: 0,
        limit: 10,
        offset: 0,
      })
      .mockResolvedValueOnce({ items: [], count: 0 });
    authMock.apiPut.mockResolvedValueOnce({
      status: "success",
      word: "focus",
      new_status: "mastered",
      review_items_updated: 0,
      review_items_removed: 0,
    });

    await logVocabularyLookup(
      { word: "focus", source_type: "reading" },
      settings,
    );
    await getUnfamiliarItems("all", "recent", 10, 0, "focus", settings);
    await createReviewItem(
      {
        source_id: "plain_text:item:0",
        sentence_index: 0,
        sentence_text: "Keep focus.",
        highlighted_items: ["focus"],
      },
      settings,
    );
    await getReviewQueue(20, settings);
    await updateWordProficiency({ word: "focus", status: "mastered" }, settings);

    expect(authMock.apiPost).toHaveBeenCalledWith("/api/vocabulary/log", {
      source_type: "reading",
      word: "focus",
    });
    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/vocabulary/unfamiliar-items?item_type=all&sort=recent&limit=10&offset=0&q=focus",
    );
    expect(authMock.apiPost).toHaveBeenCalledWith("/api/review/create", {
      source_id: "plain_text:item:0",
      sentence_index: 0,
      sentence_text: "Keep focus.",
      highlighted_items: ["focus"],
    });
    expect(authMock.apiGet).toHaveBeenCalledWith("/api/review/queue?limit=20");
    expect(authMock.apiPut).toHaveBeenCalledWith("/api/proficiency/word", {
      word: "focus",
      status: "mastered",
    });
  });
});
