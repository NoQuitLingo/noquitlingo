import { describe, expect, it } from "vitest";

import { buildReadingArticleRoute, normalizeInitialReadingBookId } from "./readingEntryRoute";

describe("reading entry route helpers", () => {
  it("keeps the backend-provided book id as the initial reading library selection", () => {
    expect(normalizeInitialReadingBookId("the-economist-2026")).toBe(
      "the-economist-2026",
    );
    expect(normalizeInitialReadingBookId(["first", "second"])).toBe("first");
  });

  it("builds the mobile reading detail route from a source id", () => {
    expect(buildReadingArticleRoute("epub:book id:12")).toBe(
      "/reading/epub%3Abook%20id%3A12",
    );
  });
});
