import { describe, expect, it } from "vitest";

import { resolveReadingBootstrapTarget } from "./bootstrap";

describe("resolveReadingBootstrapTarget", () => {
  it("prefers source_id and derives book id from epub source", () => {
    expect(
      resolveReadingBootstrapTarget("?source_id=epub:065eafb32f935ab9:0"),
    ).toEqual({
      sourceId: "epub:065eafb32f935ab9:0",
      preferredBookId: "065eafb32f935ab9",
    });
  });

  it("falls back to book_id when source_id is missing", () => {
    expect(resolveReadingBootstrapTarget("?book_id=fac03dbac40b30c7")).toEqual({
      sourceId: null,
      preferredBookId: "fac03dbac40b30c7",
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
    });
  });
});
