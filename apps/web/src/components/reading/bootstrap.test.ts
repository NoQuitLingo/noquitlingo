import { describe, expect, it } from "vitest";

import { resolveReadingBootstrapTarget } from "./bootstrap";

describe("resolveReadingBootstrapTarget", () => {
  it("prefers source_id and derives book id from epub source", () => {
    expect(
      resolveReadingBootstrapTarget("?source_id=epub:065eafb32f935ab9:0"),
    ).toEqual({
      sourceId: "epub:065eafb32f935ab9:0",
      preferredBookId: "065eafb32f935ab9",
      reviewMode: null,
      reviewItemId: null,
    });
  });

  it("removes unit format suffix when deriving book id from epub source", () => {
    expect(
      resolveReadingBootstrapTarget(
        "?source_id=epub%3A50e4830c9f80152e%40u2%3A3",
      ),
    ).toEqual({
      sourceId: "epub:50e4830c9f80152e@u2:3",
      preferredBookId: "50e4830c9f80152e",
      reviewMode: null,
      reviewItemId: null,
    });
  });

  it("removes the current and future unit model suffixes", () => {
    expect(
      resolveReadingBootstrapTarget(
        "?source_id=epub%3A50e4830c9f80152e%40u3%3A3",
      ).preferredBookId,
    ).toBe("50e4830c9f80152e");
    expect(
      resolveReadingBootstrapTarget(
        "?source_id=epub%3A50e4830c9f80152e%40u12%3A3",
      ).preferredBookId,
    ).toBe("50e4830c9f80152e");
  });

  it("opens a plain-text document without selecting an EPUB book", () => {
    expect(
      resolveReadingBootstrapTarget(
        "?book_id=unrelated&source_id=plain_text%3Aplain-text-item%3A0",
      ),
    ).toEqual({
      sourceId: "plain_text:plain-text-item:0",
      preferredBookId: null,
      reviewMode: null,
      reviewItemId: null,
    });
  });

  it.each([
    "plain_text::0",
    "plain_text:item:1",
    "plain_text:item:0:1",
    "rss:item:0",
  ])("ignores unsupported Reading target %s", (id) => {
    expect(
      resolveReadingBootstrapTarget(`?source_id=${id}`).sourceId,
    ).toBeNull();
  });

  it("falls back to book_id when source_id is missing", () => {
    expect(resolveReadingBootstrapTarget("?book_id=fac03dbac40b30c7")).toEqual({
      sourceId: null,
      preferredBookId: "fac03dbac40b30c7",
      reviewMode: null,
      reviewItemId: null,
    });
  });

  it("keeps source_id precedence when both query params exist", () => {
    expect(
      resolveReadingBootstrapTarget(
        "?book_id=fac03dbac40b30c7&source_id=epub:065eafb32f935ab9:0",
      ),
    ).toEqual({
      sourceId: "epub:065eafb32f935ab9:0",
      preferredBookId: "065eafb32f935ab9",
      reviewMode: null,
      reviewItemId: null,
    });
  });

  it("recognizes queue-launched reading review mode", () => {
    expect(
      resolveReadingBootstrapTarget(
        "?source_id=epub%3Abook%3A0&review_item_id=12&review_mode=content_review",
      ),
    ).toEqual({
      sourceId: "epub:book:0",
      preferredBookId: "book",
      reviewMode: "content_review",
      reviewItemId: "12",
    });
  });
});
