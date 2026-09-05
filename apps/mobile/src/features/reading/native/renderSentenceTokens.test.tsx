import { describe, expect, it, vi } from "vitest";
import { buildNativeSentenceTokenSpans } from "./renderSentenceTokens";

const getLookupSpans = (
  spans: ReturnType<typeof buildNativeSentenceTokenSpans>,
) => spans.filter((span) => span.lookupText);

describe("buildNativeSentenceTokenSpans", () => {
  it("preprocesses a vocabulary snapshot once across different sentence rows", () => {
    const knownWords = new Set([" WEATHER! ", "it’s"]);
    const studyPhraseSet = new Set(["steady rhythm", "take care of"]);
    const scans = [
      vi.spyOn(knownWords, "forEach"),
      vi.spyOn(knownWords, Symbol.iterator),
      vi.spyOn(studyPhraseSet, "forEach"),
      vi.spyOn(studyPhraseSet, Symbol.iterator),
    ];
    const options = { knownWords, studyPhraseSet };
    buildNativeSentenceTokenSpans({
      ...options,
      text: "Keep a steady rhythm.",
    });
    const initialScans = scans.map((scan) => scan.mock.calls.length);
    expect(initialScans.reduce((sum, count) => sum + count, 0)).toBeGreaterThan(
      0,
    );
    for (const text of [
      "Take care of it.",
      "Notice the weather.",
      "It’s fine.",
    ]) {
      buildNativeSentenceTokenSpans({ ...options, text });
    }
    expect(scans.map((scan) => scan.mock.calls.length)).toEqual(initialScans);
    scans.forEach((scan) => scan.mockRestore());
  });

  it("replaces cached decorations with new snapshots without changing token geometry", () => {
    const text = "It’s a steady rhythm in the weather.";
    const studyWordSet = new Set(["it's", "weather"]);
    const studyPhraseSet = new Set(["steady rhythm"]);
    const before = buildNativeSentenceTokenSpans({
      text,
      studyWordSet,
      studyPhraseSet,
    });
    const knownWords = new Set([" IT’S ", " WEATHER! ", " steady   rhythm! "]);
    const known = buildNativeSentenceTokenSpans({
      text,
      studyWordSet,
      studyPhraseSet,
      knownWords,
    });
    expect(getLookupSpans(known).every((span) => span.variant === "word")).toBe(
      true,
    );
    const changed = buildNativeSentenceTokenSpans({
      text,
      studyWordSet,
      knownWords: new Set(),
      studyPhraseSet: new Set(["in the weather"]),
    });
    expect(changed).toContainEqual(
      expect.objectContaining({
        text: "in",
        variant: "study-phrase",
        lookupText: "in the weather",
      }),
    );
    expect(changed).toContainEqual(
      expect.objectContaining({ text: "steady", variant: "word" }),
    );
    const geometry = (spans: typeof before) =>
      spans.map(({ key, text: token, charStart, charEnd }) => ({
        key,
        token,
        charStart,
        charEnd,
      }));
    expect(geometry(known)).toEqual(geometry(before));
    expect(geometry(changed)).toEqual(geometry(before));
  });

  it("preserves longest-first and insertion-order overlap precedence in the phrase index", () => {
    const spans = buildNativeSentenceTokenSpans({
      text: "One two three four five.",
      // Equal-length overlap must follow set order, not sentence word order.
      studyPhraseSet: new Set(["two three", "one two", "four five"]),
      wordbookPhraseSet: new Set(["two three"]),
    });
    expect(spans).toContainEqual(
      expect.objectContaining({ text: "One", variant: "word" }),
    );
    expect(spans).toContainEqual(
      expect.objectContaining({
        text: "two",
        variant: "study-phrase",
        lookupText: "two three",
      }),
    );
    const longer = buildNativeSentenceTokenSpans({
      text: "One two three four five.",
      studyPhraseSet: new Set(["two three", "one two three"]),
    });
    expect(longer).toContainEqual(
      expect.objectContaining({
        text: "One",
        variant: "study-phrase",
        lookupText: "one two three",
      }),
    );
  });

  it("indexes Unicode, apostrophe and numeric study phrases without dropping repeated matches", () => {
    const spans = buildNativeSentenceTokenSpans({
      text: "Café 21 and it’s fine; café 21 again.",
      studyPhraseSet: new Set(["café 21", "it's fine"]),
    });
    expect(
      spans.filter((span) => span.isWord && span.lookupText === "café 21"),
    ).toHaveLength(4);
    expect(spans).toContainEqual(
      expect.objectContaining({
        text: "it’s",
        variant: "study-phrase",
        lookupText: "it's fine",
      }),
    );
  });
  it("reuses compiled token patterns across study phrases", () => {
    const NativeRegExp = globalThis.RegExp;
    let runtimeCompilationCount = 0;
    const RegExpProxy = new Proxy(NativeRegExp, {
      apply(target, thisArg, argumentsList) {
        runtimeCompilationCount += 1;
        return Reflect.apply(target, thisArg, argumentsList);
      },
      construct(target, argumentsList, newTarget) {
        runtimeCompilationCount += 1;
        return Reflect.construct(target, argumentsList, newTarget);
      },
    });

    globalThis.RegExp = RegExpProxy as RegExpConstructor;
    try {
      buildNativeSentenceTokenSpans({
        text: "Focus on the big deal today.",
        studyPhraseSet: new Set([
          "big deal",
          "focus on",
          "take care of",
          "come to the conclusion",
        ]),
      });
    } finally {
      globalThis.RegExp = NativeRegExp;
    }

    expect(runtimeCompilationCount).toBe(0);
  });

  it("keeps Wordbook phrase styling distinct from study phrases", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Please take care of it.",
        wordbookPhraseSet: new Set(["take care of"]),
      }),
    );
    expect(spans).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: "take",
          lookupText: "take care of",
          variant: "wordbook-phrase",
        }),
      ]),
    );
    expect(spans).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          lookupText: "take care of",
          variant: "study-phrase",
        }),
      ]),
    );
  });

  it("lets study phrases beat collocation styling", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Focus on the big deal today.",
        showHighlights: true,
        studyPhraseSet: new Set(["big deal"]),
        collocations: [
          {
            text: "big deal",
            start_word_idx: 3,
            end_word_idx: 4,
            key_word: "deal",
          },
        ],
      }),
    );

    expect(spans).not.toContainEqual(
      expect.objectContaining({ text: "big deal", lookupText: "big deal" }),
    );
    expect(spans).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: "big",
          lookupText: "big deal",
          variant: "study-phrase",
          continuesToNext: true,
        }),
        expect.objectContaining({
          text: " ",
          lookupText: "big deal",
          variant: "study-phrase",
          continuesFromPrevious: true,
          continuesToNext: true,
        }),
        expect.objectContaining({
          text: "deal",
          lookupText: "big deal",
          keyWord: "deal",
          variant: "study-phrase",
          continuesFromPrevious: true,
        }),
      ]),
    );
  });

  it("renders study phrases before collocation results arrive", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Focus on the big deal today.",
        showHighlights: true,
        studyPhraseSet: new Set(["big deal"]),
        collocations: [],
      }),
    );

    expect(spans).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: "big",
          lookupText: "big deal",
          variant: "study-phrase",
          continuesToNext: true,
        }),
        expect.objectContaining({
          text: "deal",
          lookupText: "big deal",
          variant: "study-phrase",
          continuesFromPrevious: true,
        }),
      ]),
    );
  });

  it("keeps studied phrases split on word boundaries in native rows", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Focus on the big deal today.",
        showHighlights: true,
        preserveWordBoundaries: true,
        studyPhraseSet: new Set(["big deal"]),
        collocations: [
          {
            text: "big deal",
            start_word_idx: 3,
            end_word_idx: 4,
            key_word: "deal",
          },
        ],
      }),
    );

    expect(spans).not.toContainEqual(
      expect.objectContaining({
        text: "big deal",
        lookupText: "big deal",
      }),
    );
    expect(spans).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: "big",
          lookupText: "big deal",
          variant: "study-phrase",
          continuesToNext: true,
        }),
        expect.objectContaining({
          text: " ",
          lookupText: "big deal",
          variant: "study-phrase",
          continuesFromPrevious: true,
          continuesToNext: true,
        }),
        expect.objectContaining({
          text: "deal",
          lookupText: "big deal",
          keyWord: "deal",
          variant: "study-phrase",
          continuesFromPrevious: true,
        }),
      ]),
    );
    expect(spans.filter((span) => span.lookupText === "big deal")).toHaveLength(
      3,
    );
  });

  it("splits long studied phrases when preserving word boundaries to avoid full-line highlights", () => {
    const phrase = "not so much a discrete 21st-century emergency as";
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: `The crisis is ${phrase} the latest expression.`,
        showHighlights: true,
        preserveWordBoundaries: true,
        studyPhraseSet: new Set([phrase]),
        collocations: [
          {
            text: phrase,
            start_word_idx: 3,
            end_word_idx: 10,
            key_word: "emergency",
          },
        ],
      }),
    );

    expect(spans).not.toContainEqual(
      expect.objectContaining({
        text: phrase,
        lookupText: phrase,
        variant: "study-phrase",
      }),
    );
    expect(
      spans.filter((span) => span.lookupText === phrase).length,
    ).toBeGreaterThan(1);
  });

  it("keeps multi-word collocation underlines continuous across internal spaces", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Hungary is now threatening to block a loan.",
        showHighlights: true,
        collocations: [
          {
            text: "threatening to block",
            start_word_idx: 3,
            end_word_idx: 5,
            key_word: "block",
          },
        ],
      }),
    );

    expect(spans).not.toContainEqual(
      expect.objectContaining({
        text: "threatening to block",
        lookupText: "threatening to block",
      }),
    );
    expect(spans).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: "threatening",
          lookupText: "threatening to block",
          variant: "collocation",
          continuesToNext: true,
        }),
        expect.objectContaining({
          text: " ",
          lookupText: "threatening to block",
          variant: "collocation",
          continuesFromPrevious: true,
          continuesToNext: true,
        }),
        expect.objectContaining({
          text: "to",
          lookupText: "threatening to block",
          variant: "collocation",
          continuesFromPrevious: true,
          continuesToNext: true,
        }),
        expect.objectContaining({
          text: " ",
          lookupText: "threatening to block",
          variant: "collocation",
          continuesFromPrevious: true,
          continuesToNext: true,
        }),
        expect.objectContaining({
          text: "block",
          lookupText: "threatening to block",
          keyWord: "block",
          variant: "collocation",
          continuesFromPrevious: true,
        }),
      ]),
    );
  });

  it("does not promote a collocation when it is only a substring of a longer study entry", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Who and how many participate in the market?",
        showHighlights: true,
        studyPhraseSet: new Set([
          "large language models have revolutionized how many of us work",
        ]),
        collocations: [
          {
            text: "how many",
            start_word_idx: 2,
            end_word_idx: 3,
            key_word: "how",
          },
        ],
      }),
    );

    expect(spans).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          lookupText: "how many",
          variant: "collocation",
        }),
      ]),
    );
    expect(spans).not.toContainEqual(
      expect.objectContaining({
        lookupText: "how many",
        variant: "study-phrase",
      }),
    );
  });

  it("can render collocations as one phrase span for player transcript parity", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Hungary is now threatening to block a loan.",
        showHighlights: true,
        preserveWordBoundaries: false,
        collocations: [
          {
            text: "threatening to block",
            start_word_idx: 3,
            end_word_idx: 5,
            key_word: "block",
          },
        ],
      }),
    );

    expect(spans).toContainEqual(
      expect.objectContaining({
        text: "threatening to block",
        lookupText: "threatening to block",
        keyWord: "block",
        variant: "collocation",
      }),
    );
    expect(
      spans.filter((span) => span.lookupText === "threatening to block"),
    ).toHaveLength(1);
  });

  it("preserves multi-word collocation keywords", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Federal budget cuts changed the plan.",
        showHighlights: true,
        preserveWordBoundaries: false,
        collocations: [
          {
            text: "Federal budget cuts",
            start_word_idx: 0,
            end_word_idx: 2,
            key_word: "budget cuts",
          },
        ],
      }),
    );

    expect(spans).toContainEqual(
      expect.objectContaining({
        text: "Federal budget cuts",
        lookupText: "federal budget cuts",
        keyWord: "budget cuts",
      }),
    );
  });

  it("applies study-word styling to isolated tokens", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Focus on clarity.",
        showHighlights: true,
        studyWordSet: new Set(["focus"]),
      }),
    );

    expect(spans).toContainEqual(
      expect.objectContaining({
        text: "Focus",
        lookupText: "focus",
        variant: "study-word",
      }),
    );
  });

  it("suppresses study-word styling when the token is already known", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Focus on clarity.",
        showHighlights: true,
        studyWordSet: new Set(["focus"]),
        knownWords: new Set(["focus"]),
      }),
    );

    expect(spans).toContainEqual(
      expect.objectContaining({
        text: "Focus",
        lookupText: "focus",
        variant: "word",
      }),
    );
  });

  it("applies vocabulary styling only when the token is still unknown", () => {
    const highlighted = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Focus on clarity.",
        showHighlights: true,
        highlightSet: new Set(["clarity"]),
      }),
    );

    const suppressed = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Focus on clarity.",
        showHighlights: true,
        highlightSet: new Set(["clarity"]),
        knownWords: new Set(["clarity"]),
      }),
    );

    expect(highlighted).toContainEqual(
      expect.objectContaining({
        text: "clarity",
        lookupText: "clarity",
        variant: "vocab",
      }),
    );
    expect(suppressed).toContainEqual(
      expect.objectContaining({
        text: "clarity",
        lookupText: "clarity",
        variant: "word",
      }),
    );
  });

  it("suppresses collocation emphasis when the phrase is already known", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Focus on the big deal today.",
        showHighlights: true,
        knownWords: new Set(["big deal"]),
        collocations: [
          {
            text: "big deal",
            start_word_idx: 3,
            end_word_idx: 4,
            key_word: "deal",
          },
        ],
      }),
    );

    expect(spans).not.toContainEqual(
      expect.objectContaining({
        lookupText: "big deal",
      }),
    );
    expect(spans).toContainEqual(
      expect.objectContaining({
        text: "big",
        lookupText: "big",
        variant: "word",
      }),
    );
    expect(spans).toContainEqual(
      expect.objectContaining({
        text: "deal",
        lookupText: "deal",
        variant: "word",
      }),
    );
  });

  it("ignores collocations whose word range extends past the sentence", () => {
    const spans = getLookupSpans(
      buildNativeSentenceTokenSpans({
        text: "Focus.",
        showHighlights: true,
        collocations: [
          {
            text: "focus missing",
            start_word_idx: 0,
            end_word_idx: 1,
            key_word: "focus",
          },
        ],
      }),
    );

    expect(spans).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          text: "Focus",
          lookupText: "focus",
          variant: "word",
        }),
      ]),
    );
    expect(spans).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ lookupText: "focus missing" }),
      ]),
    );
  });
});
