import { describe, expect, it } from "vitest";
import { buildReadingRenderArticle } from "./renderArticle";

const makeArticle = (overrides: Record<string, unknown> = {}) =>
  ({
    id: "epub:book-id:7",
    source_id: "epub:book-id:7",
    title: "Reading Title",
    author: "Author",
    content: "Focus on the big deal clarity.",
    created_at: "2026-04-21T10:00:00.000Z",
    updated_at: "2026-04-21T10:00:00.000Z",
    book_code: "demo",
    status: "in_progress",
    blocks: [],
    sentence_count: 1,
    word_count: 6,
    highlightSet: {},
    studyHighlightSet: { focus: true, "big deal": true },
    studyWordSet: new Set<string>(["focus"]),
    studyPhraseSet: new Set<string>(["big deal"]),
    unclearSentenceMap: {},
    metadata: { filename: "demo.epub" },
    ...overrides,
  }) as any;

describe("buildReadingRenderArticle", () => {
  it("merges lookup drawer items into study word and phrase highlights", () => {
    const article = buildReadingRenderArticle(
      makeArticle({
        studyHighlightSet: {},
        studyWordSet: new Set<string>(),
        studyPhraseSet: new Set<string>(),
      }),
      [
        {
          key: "id:1",
          id: 1,
          text: "clarity",
          sentence: "Focus on the big deal clarity.",
          sentenceIndex: 0,
          sourceId: "epub:book-id:7",
          createdAt: "2026-04-21T10:00:00.000Z",
          count: 1,
        },
        {
          key: "id:2",
          id: 2,
          text: "big deal",
          sentence: "Focus on the big deal clarity.",
          sentenceIndex: 0,
          sourceId: "epub:book-id:7",
          createdAt: "2026-04-21T10:00:00.000Z",
          count: 1,
        },
      ],
      new Set<string>(),
    );

    expect(article?.studyHighlightSet?.clarity).toBe(true);
    expect(article?.studyHighlightSet?.["big deal"]).toBe(true);
    expect(article?.studyWordSet?.has("clarity")).toBe(true);
    expect(article?.studyPhraseSet?.has("big deal")).toBe(true);
  });

  it("keeps the same article object when lookup drawer items are already in the bundle overlay", () => {
    const baseArticle = makeArticle();
    const article = buildReadingRenderArticle(
      baseArticle,
      [
        {
          key: "id:1",
          id: 1,
          text: "focus",
          sentence: "Focus on the big deal clarity.",
          sentenceIndex: 0,
          sourceId: "epub:book-id:7",
          createdAt: "2026-04-21T10:00:00.000Z",
          count: 1,
        },
        {
          key: "id:2",
          id: 2,
          text: "big deal",
          sentence: "Focus on the big deal clarity.",
          sentenceIndex: 0,
          sourceId: "epub:book-id:7",
          createdAt: "2026-04-21T10:00:00.000Z",
          count: 1,
        },
      ],
      new Set<string>(),
    );

    expect(article).toBe(baseArticle);
  });

  it("suppresses deleted lookup texts from both base and merged study highlights", () => {
    const article = buildReadingRenderArticle(
      makeArticle(),
      [
        {
          key: "id:3",
          id: 3,
          text: "clarity",
          sentence: "Focus on the big deal clarity.",
          sentenceIndex: 0,
          sourceId: "epub:book-id:7",
          createdAt: "2026-04-21T10:00:00.000Z",
          count: 1,
        },
      ],
      new Set<string>(["focus", "clarity"]),
    );

    expect(article?.studyHighlightSet?.focus).toBeUndefined();
    expect(article?.studyHighlightSet?.clarity).toBeUndefined();
    expect(article?.studyWordSet?.has("focus")).toBe(false);
    expect(article?.studyWordSet?.has("clarity")).toBe(false);
    expect(article?.studyPhraseSet?.has("big deal")).toBe(true);
  });

  it("merges the shared highlight snapshot and lets mastered entries suppress bundle highlights", () => {
    const article = buildReadingRenderArticle(
      makeArticle({
        content:
          "What impact does government spending or tax policy have on the economy?",
        studyHighlightSet: { legacy: true },
        studyWordSet: new Set<string>(["legacy"]),
        studyPhraseSet: new Set<string>(),
      }),
      [],
      new Set<string>(),
      {
        studyWordSet: new Set(["government"]),
        studyPhraseSet: new Set<string>(),
        wordbookWordSet: new Set(["policy"]),
        wordbookPhraseSet: new Set<string>(),
        masteredWordSet: new Set(["legacy"]),
        masteredPhraseSet: new Set<string>(),
      },
    );

    expect(article?.studyWordSet).toEqual(new Set(["government"]));
    expect(article?.studyHighlightSet).toEqual({ government: true });
    expect(article?.studyWordSet?.has("legacy")).toBe(false);
  });
});
