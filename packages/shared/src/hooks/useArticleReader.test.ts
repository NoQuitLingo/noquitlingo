import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, readingApi } from "@lumoralingo/api";

import { setPlatformAdapter } from "../platform/adapter";
import { ACCOUNT_REGISTRY_STORAGE_KEY } from "../utils/accountRegistry";
import {
  getArticleReaderErrorCode,
  getArticleReaderErrorMessage,
  getCollocationBootstrapAnchorHint,
  inferReadingSourceType,
  loadArticleReaderDetail,
  mergePendingReadingProgress,
  normalizeArticleDetail,
  resolveReadingTrackerArticleId,
  shouldRetryArticleReaderRequest,
} from "./useArticleReader";

describe("getCollocationBootstrapAnchorHint", () => {
  it("uses only sentence pending progress as a bundle cache hint", () => {
    expect(
      getCollocationBootstrapAnchorHint({ kind: "sentence", index: 42 }),
    ).toBe(42);
    expect(getCollocationBootstrapAnchorHint({ kind: "page", index: 4 })).toBe(
      null,
    );
    expect(getCollocationBootstrapAnchorHint(null)).toBe(null);
  });

  it("infers canonical source prefixes while keeping legacy ids on epub", () => {
    expect(inferReadingSourceType("epub:book:42")).toBe("epub");
    expect(inferReadingSourceType("legacy-article-id")).toBe("epub");
  });
});

describe("article reader failures", () => {
  it("does not expose transport details in reader copy", () => {
    expect(
      getArticleReaderErrorMessage(
        new Error("GET https://private.example/book?token=secret failed"),
      ),
    ).toBe("We couldn't load this book. Try again.");
  });

  it("turns a migration blocker into a learning-data-safe message", () => {
    const error = new ApiError(
      422,
      "This book's learning positions could not be migrated safely.",
      undefined,
      {
        code: "epub_migration_blocked",
        index_status: "migration_blocked",
      },
    );

    expect(getArticleReaderErrorMessage(error)).toBe(
      "Saved reading and review positions are being migrated. Your learning data is preserved; try this book again after indexing finishes.",
    );
    expect(getArticleReaderErrorCode(error)).toBe("epub_migration_blocked");
    expect(shouldRetryArticleReaderRequest(0, error)).toBe(false);
  });

  it("bounds retries for temporary preparation and server failures", () => {
    const preparing = new ApiError(409, "Artifact not active");
    const unavailable = new ApiError(503, "Service unavailable");

    expect(shouldRetryArticleReaderRequest(0, preparing)).toBe(true);
    expect(shouldRetryArticleReaderRequest(1, preparing)).toBe(true);
    expect(shouldRetryArticleReaderRequest(2, preparing)).toBe(false);
    expect(shouldRetryArticleReaderRequest(0, unavailable)).toBe(true);
    expect(shouldRetryArticleReaderRequest(2, unavailable)).toBe(false);
    expect(getArticleReaderErrorMessage(preparing)).toBe(
      "This book is still being prepared. Please try again shortly.",
    );
  });
});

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
        metadata: {
          filename: "book.epub",
          resume_anchor: { kind: "page", index: 1 },
        },
      }),
    ).resolves.toMatchObject({
      metadata: {
        filename: "book.epub",
        resume_anchor: { kind: "page", index: 4 },
      },
    });
  });

  it("can omit the duplicate sentence projection from content bundles", async () => {
    const getArticleDetail = vi
      .spyOn(readingApi, "getArticleDetail")
      .mockResolvedValueOnce({
        id: "epub:stable:1",
        source_type: "epub",
        title: "Chapter",
        blocks: [],
        metadata: { filename: "book.epub" },
      });

    try {
      await loadArticleReaderDetail("epub:stable:1", {
        trackingOwner: "reading",
        includeCollocationBootstrap: true,
        includeSentences: false,
      });

      expect(getArticleDetail).toHaveBeenCalledWith("epub:stable:1", {
        includeCollocationBootstrap: true,
        collocationAnchorIndex: undefined,
        includeSentences: false,
      });
    } finally {
      getArticleDetail.mockRestore();
    }
  });

  it("re-requests an alias bundle around stable-id local sentence progress before publish", async () => {
    storageData.set(
      "lumoralingo:content-progress-pending:v1:account-1:https%3A%2F%2Fapi.test:epub:epub%3Astable%3A1",
      JSON.stringify({
        source_type: "epub",
        source_id: "epub:stable:1",
        anchor: { kind: "sentence", index: 42 },
        saved_at: "2026-01-01T00:00:00.000Z",
        attempt_count: 1,
      }),
    );
    const bundle = {
      id: "epub:stable:1",
      source_type: "epub",
      title: "Chapter",
      blocks: [],
      metadata: { filename: "book.epub" },
      collocation_bootstrap: {
        anchor_index: 1,
        anchor_source: "server_resume" as const,
        start_index: 0,
        end_index: 16,
        requested_sentence_count: 17,
        cache_hit_count: 0,
        cache_miss_count: 17,
        entries: [],
      },
    };
    const getArticleDetail = vi
      .spyOn(readingApi, "getArticleDetail")
      .mockResolvedValueOnce(bundle)
      .mockResolvedValueOnce({
        ...bundle,
        collocation_bootstrap: {
          ...bundle.collocation_bootstrap,
          anchor_index: 42,
          anchor_source: "client_hint" as const,
          start_index: 34,
          end_index: 57,
          requested_sentence_count: 24,
          cache_miss_count: 24,
        },
      });

    try {
      const result = await loadArticleReaderDetail("epub:alias:1", {
        trackingOwner: "reading",
        includeCollocationBootstrap: true,
      });

      expect(getArticleDetail).toHaveBeenNthCalledWith(1, "epub:alias:1", {
        includeCollocationBootstrap: true,
        collocationAnchorIndex: undefined,
      });
      expect(getArticleDetail).toHaveBeenNthCalledWith(2, "epub:alias:1", {
        includeCollocationBootstrap: true,
        collocationAnchorIndex: 42,
      });
      expect(result.metadata.resume_anchor).toEqual({
        kind: "sentence",
        index: 42,
      });
      expect(result.collocation_bootstrap?.anchor_index).toBe(42);
      expect(result.readerDiagnostics?.collocationAnchorHint).toBe(42);
    } finally {
      getArticleDetail.mockRestore();
    }
  });

  it("keeps the first alias bundle when the cache-only anchor reread fails", async () => {
    storageData.set(
      "lumoralingo:content-progress-pending:v1:account-1:https%3A%2F%2Fapi.test:epub:epub%3Astable%3A1",
      JSON.stringify({
        source_type: "epub",
        source_id: "epub:stable:1",
        anchor: { kind: "sentence", index: 42 },
        saved_at: "2026-01-01T00:00:00.000Z",
        attempt_count: 1,
      }),
    );
    const firstBundle = {
      id: "epub:stable:1",
      source_type: "epub",
      title: "Chapter",
      blocks: [],
      metadata: { filename: "book.epub" },
      collocation_bootstrap: {
        anchor_index: 1,
        anchor_source: "server_resume" as const,
        start_index: 0,
        end_index: 16,
        requested_sentence_count: 17,
        cache_hit_count: 0,
        cache_miss_count: 17,
        entries: [],
      },
    };
    const getArticleDetail = vi
      .spyOn(readingApi, "getArticleDetail")
      .mockResolvedValueOnce(firstBundle)
      .mockRejectedValueOnce(new Error("cache snapshot unavailable"));

    try {
      const result = await loadArticleReaderDetail("epub:alias:1", {
        trackingOwner: "reading",
        includeCollocationBootstrap: true,
      });

      expect(getArticleDetail).toHaveBeenCalledTimes(2);
      expect(result.title).toBe("Chapter");
      expect(result.metadata.resume_anchor).toEqual({
        kind: "sentence",
        index: 42,
      });
      expect(result.collocation_bootstrap).toBeUndefined();
      expect(result.readerDiagnostics?.collocationAnchorHint).toBe(42);
    } finally {
      getArticleDetail.mockRestore();
    }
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
