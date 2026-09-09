import { describe, expect, it } from "vitest";

import { resolveSentenceStudyBootstrapTarget } from "./bootstrap";

describe("resolveSentenceStudyBootstrapTarget", () => {
  it("keeps a plain-text unit as a direct target without inventing an EPUB book", () => {
    expect(
      resolveSentenceStudyBootstrapTarget(
        "?source_id=plain_text%3Amy-text%3A0&sentence=1",
      ),
    ).toEqual({
      sourceId: "plain_text:my-text:0",
      preferredBookId: null,
      sentenceIndex: 1,
    });
  });
  it("prefers source_id and derives book id from epub source", () => {
    expect(
      resolveSentenceStudyBootstrapTarget(
        "?source_id=epub:065eafb32f935ab9:0&book_id=ignored&sentence=12",
      ),
    ).toEqual({
      sourceId: "epub:065eafb32f935ab9:0",
      preferredBookId: "065eafb32f935ab9",
      sentenceIndex: 12,
    });
  });

  it("removes unit format suffix when deriving book id from epub source", () => {
    expect(
      resolveSentenceStudyBootstrapTarget(
        "?source_id=epub%3A50e4830c9f80152e%40u2%3A3&sentence=12",
      ),
    ).toEqual({
      sourceId: "epub:50e4830c9f80152e@u2:3",
      preferredBookId: "50e4830c9f80152e",
      sentenceIndex: 12,
    });
  });

  it("removes the current and future unit model suffixes", () => {
    expect(
      resolveSentenceStudyBootstrapTarget(
        "?source_id=epub%3A50e4830c9f80152e%40u3%3A3&sentence=12",
      ).preferredBookId,
    ).toBe("50e4830c9f80152e");
    expect(
      resolveSentenceStudyBootstrapTarget(
        "?source_id=epub%3A50e4830c9f80152e%40u12%3A3&sentence=12",
      ).preferredBookId,
    ).toBe("50e4830c9f80152e");
  });

  it("falls back to book_id when source_id is missing", () => {
    expect(
      resolveSentenceStudyBootstrapTarget(
        "?book_id=fac03dbac40b30c7&sentence=3",
      ),
    ).toEqual({
      sourceId: null,
      preferredBookId: "fac03dbac40b30c7",
      sentenceIndex: 3,
    });
  });

  it("returns null sentence index when sentence query is invalid", () => {
    expect(
      resolveSentenceStudyBootstrapTarget(
        "?source_id=epub:065eafb32f935ab9:0&sentence=abc",
      ),
    ).toEqual({
      sourceId: "epub:065eafb32f935ab9:0",
      preferredBookId: "065eafb32f935ab9",
      sentenceIndex: null,
    });
  });
});
