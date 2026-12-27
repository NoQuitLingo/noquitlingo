import { describe, expect, it } from "vitest";
import { ApiError } from "@noquitlingo/api";
import {
  getArticleReaderErrorCode,
  getArticleReaderErrorDescriptor,
  normalizeArticleDetail,
} from "./articleReaderModel";

describe("article reader failures", () => {
  it("does not expose transport details in reader copy", () => {
    expect(
      getArticleReaderErrorDescriptor(
        new Error("GET https://private.example/book?token=secret failed"),
      ),
    ).toEqual({ id: "reading:errors.loadFailed" });
  });

  it("turns a migration blocker into a learning-data-safe message", () => {
    const error = new ApiError(
      422,
      "This book's learning positions could not be migrated safely.",
      undefined,
      {
        code: "epub.migration.blocked",
        params: { index_status: "migration_blocked" },
        retryable: false,
      },
    );

    expect(getArticleReaderErrorDescriptor(error)).toEqual({
      id: "reading:errors.migrationBlocked",
    });
    expect(getArticleReaderErrorCode(error)).toBe("epub.migration.blocked");
  });

  it("maps temporary preparation failures to safe copy", () => {
    const preparing = new ApiError(409, "Artifact not active");

    expect(getArticleReaderErrorDescriptor(preparing)).toEqual({
      id: "reading:errors.preparing",
    });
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
