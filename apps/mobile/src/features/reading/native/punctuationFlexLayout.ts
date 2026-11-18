import type { NativeSentenceTokenSpan } from "./types";

export interface NativeSentenceFlexLayoutUnit {
  key: string;
  spans: NativeSentenceTokenSpan[];
}

const OPENING_PUNCTUATION = new Set(Array.from("（《「『【〔〈“‘([{«"));
const CLOSING_PUNCTUATION = new Set(
  Array.from("，。；：！？、）》」』】〕〉”’,.;:!?)]}»…"),
);

const containsOnly = (text: string, characters: Set<string>): boolean => {
  const codePoints = Array.from(text);
  return (
    codePoints.length > 0 &&
    codePoints.every((codePoint) => characters.has(codePoint))
  );
};

const createUnit = (
  spans: NativeSentenceTokenSpan[],
): NativeSentenceFlexLayoutUnit => ({
  key: `${spans[0]?.key || "empty"}:flex-unit`,
  spans,
});

/** Keep punctuation with its neighbor without merging lexical Text hosts. */
export const buildNativePunctuationFlexLayoutUnits = (
  spans: NativeSentenceTokenSpan[],
): NativeSentenceFlexLayoutUnit[] => {
  const units: NativeSentenceFlexLayoutUnit[] = [];
  let pendingOpeningSpans: NativeSentenceTokenSpan[] = [];

  const flushPendingOpeningSpans = () => {
    if (!pendingOpeningSpans.length) return;
    units.push(createUnit(pendingOpeningSpans));
    pendingOpeningSpans = [];
  };

  spans.forEach((fragment) => {
    if (fragment.hardBreak) {
      flushPendingOpeningSpans();
      units.push(createUnit([fragment]));
      return;
    }

    if (containsOnly(fragment.text, OPENING_PUNCTUATION)) {
      pendingOpeningSpans.push(fragment);
      return;
    }

    if (pendingOpeningSpans.length && /^\s+$/u.test(fragment.text)) {
      pendingOpeningSpans.push(fragment);
      return;
    }

    if (containsOnly(fragment.text, CLOSING_PUNCTUATION)) {
      const previousUnit = units[units.length - 1];
      if (previousUnit && !previousUnit.spans.some((span) => span.hardBreak)) {
        previousUnit.spans.push(...pendingOpeningSpans, fragment);
        pendingOpeningSpans = [];
        return;
      }
    }

    units.push(createUnit([...pendingOpeningSpans, fragment]));
    pendingOpeningSpans = [];
  });

  flushPendingOpeningSpans();
  return units;
};
