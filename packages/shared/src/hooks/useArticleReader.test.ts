import { beforeEach, describe, expect, it, vi } from "vitest";

import { setPlatformAdapter } from "../platform/adapter";
import { ACCOUNT_REGISTRY_STORAGE_KEY } from "../utils/accountRegistry";
import {
  mergePendingReadingProgress,
  normalizeArticleDetail,
  resolveReadingTrackerArticleId,
} from "./useArticleReader";

describe("normalizeArticleDetail", () => {
  it("uses the canonical bundle id as source_id when source_id is missing", () => {
    const article = normalizeArticleDetail({
      id: "epub:stable-book@u2:3",
      title: "Chapter",
      author: "Author",
      content: "",
      created_at: "",
      updated_at: "",
      book_code: "book",
      status: "in_progress",
      blocks: [],
      sentence_count: 0,
      word_count: 0,
      metadata: { filename: "book.epub" },
    });

    expect(article.source_id).toBe("epub:stable-book@u2:3");
  });

  it("maps backend full_text to content for whole-article matching", () => {
    const article = normalizeArticleDetail({
      id: "epub:stable-book@u2:3",
      full_text: "Democracy is the epitome of capitalism.",
      blocks: [],
      metadata: { filename: "book.epub" },
    });

    expect(article.content).toBe("Democracy is the epitome of capitalism.");
  });
});

describe("mergePendingReadingProgress", () => {
  const storageData = new Map<string, string>();
  const storageAdapter = {
    getItem: vi.fn(async (key: string) => storageData.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      storageData.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => {
      storageData.delete(key);
    }),
  };

  beforeEach(() => {
    storageData.clear();
    storageData.set(
      ACCOUNT_REGISTRY_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        activeAccountId: "account-1",
        accounts: [
          {
            id: "account-1",
            email: "reader@test.com",
            backendBaseUrl: "https://api.test",
            status: "active",
            createdAt: "2026-01-01T00:00:00.000Z",
            lastUsedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
        tokensByAccountId: {},
        migratedLegacy: true,
      }),
    );
    storageAdapter.getItem.mockClear();
    storageAdapter.setItem.mockClear();
    storageAdapter.removeItem.mockClear();
    setPlatformAdapter({
      visibility: {
        onVisibilityChange: () => () => {},
      },
      storage: storageAdapter,
    });
  });

  it("overlays scoped pending progress onto the returned resume anchor", async () => {
    storageData.set(
      "lumoralingo:content-progress-pending:v1:account-1:https%3A%2F%2Fapi.test:epub:epub%3Aalias%3A1",
      JSON.stringify({
        source_type: "epub",
        source_id: "epub:alias:1",
        anchor: { kind: "page", index: 4 },
        saved_at: "2026-01-01T00:00:00.000Z",
        attempt_count: 1,
      }),
    );

    await expect(
      mergePendingReadingProgress("epub:alias:1", {
        id: 1,
        title: "Chapter",
        author: "Author",
        content: "",
        created_at: "",
        updated_at: "",
        book_code: "book",
        source_id: "epub:stable:1",
        status: "in_progress",
        blocks: [],
        sentence_count: 0,
        word_count: 0,
        metadata: { filename: "book.epub", resume_anchor: { kind: "page", index: 1 } },
      }),
    ).resolves.toMatchObject({
      metadata: {
        filename: "book.epub",
        resume_anchor: { kind: "page", index: 4 },
      },
    });
  });
});

describe("resolveReadingTrackerArticleId", () => {
  it("falls back to the bundle id because content bundles do not expose source_id", () => {
    expect(
      resolveReadingTrackerArticleId("epub:route:0", {
        id: "epub:bundle:0",
        title: "Chapter",
        author: "Author",
        content: "",
        created_at: "",
        updated_at: "",
        book_code: "book",
        status: "in_progress",
        blocks: [],
        sentence_count: 0,
        word_count: 0,
        metadata: { filename: "book.epub" },
      } as any),
    ).toBe("epub:bundle:0");
  });

  it("uses the route source id when the bundle has no usable id", () => {
    expect(resolveReadingTrackerArticleId("epub:route:0", null)).toBe(
      "epub:route:0",
    );
  });
});
