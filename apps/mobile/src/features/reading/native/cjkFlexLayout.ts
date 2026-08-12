import { resolveReadingLookupText } from "@lumoralingo/shared";
import type { NativeSentenceTokenSpan } from "./types";

export interface NativeCjkFlexLayoutUnit {
  key: string;
  spans: NativeSentenceTokenSpan[];
}

const CJK_CHARACTER_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const COMBINING_MARK_PATTERN = /\p{Mark}/u;
const MAX_CJK_CHARACTERS_PER_UNIT = 2;

const OPENING_PUNCTUATION = new Set(Array.from("（《「『【〔〈“‘([{«"));
const CLOSING_PUNCTUATION = new Set(
  Array.from("，。；：！？、）》」』】〕〉”’,.;:!?)]}»…"),
);

const containsCjk = (text: string): boolean => CJK_CHARACTER_PATTERN.test(text);

const resolveFragmentLookupText = (
  span: NativeSentenceTokenSpan,
  fragmentText: string,
): string | undefined =>
  resolveReadingLookupText(fragmentText, span.lookupText);

const containsOnly = (text: string, characters: Set<string>): boolean => {
  const codePoints = Array.from(text);
  return (
    codePoints.length > 0 &&
    codePoints.every((codePoint) => characters.has(codePoint))
  );
};

interface TextPart {
  text: string;
  start: number;
  end: number;
}

const splitTextIntoCjkParts = (text: string): TextPart[] => {
  const parts: TextPart[] = [];
  let currentText = "";
  let currentStart = 0;
  let currentKind: "cjk" | "other" | null = null;
  let currentCjkCount = 0;
  let cursor = 0;

  const flush = () => {
    if (!currentText) return;
    parts.push({ text: currentText, start: currentStart, end: cursor });
    currentText = "";
    currentKind = null;
    currentCjkCount = 0;
  };

  Array.from(text).forEach((codePoint) => {
    const codePointLength = codePoint.length;
    if (COMBINING_MARK_PATTERN.test(codePoint) && currentText) {
      currentText += codePoint;
      cursor += codePointLength;
      return;
    }

    const kind = containsCjk(codePoint) ? "cjk" : "other";
    const shouldStartPart =
      currentKind !== kind ||
      (kind === "cjk" && currentCjkCount >= MAX_CJK_CHARACTERS_PER_UNIT);
    if (currentText && shouldStartPart) flush();
    if (!currentText) {
      currentStart = cursor;
      currentKind = kind;
    }

    currentText += codePoint;
    if (kind === "cjk") currentCjkCount += 1;
    cursor += codePointLength;
  });
  flush();

  return parts;
};

const splitSpanForCjkLayout = (
  span: NativeSentenceTokenSpan,
): NativeSentenceTokenSpan[] => {
  if (span.hardBreak || !containsCjk(span.text)) return [span];

  const parts = splitTextIntoCjkParts(span.text);
  if (parts.length <= 1) {
    const lookupText = resolveFragmentLookupText(span, span.text);
    return lookupText === span.lookupText ? [span] : [{ ...span, lookupText }];
  }

  return parts.map((part, index) => ({
    ...span,
    key: `${span.key}:cjk:${part.start}-${part.end}`,
    text: part.text,
    lookupText: resolveFragmentLookupText(span, part.text),
    charStart:
      typeof span.charStart === "number"
        ? span.charStart + part.start
        : undefined,
    charEnd:
      typeof span.charStart === "number"
        ? span.charStart + part.end
        : undefined,
    layoutContinuesFromPrevious: index > 0,
    layoutContinuesToNext: index < parts.length - 1,
  }));
};

const createUnit = (
  spans: NativeSentenceTokenSpan[],
): NativeCjkFlexLayoutUnit => ({
  key: `${spans[0]?.key || "empty"}:flex-unit`,
  spans,
});

/**
 * Builds bounded Yoga flex items for CJK-rich sentences. Highlight and lookup
 * spans stay as real Text views; only prohibited opening/closing punctuation is
 * grouped with a neighboring item so it cannot wrap by itself.
 */
export const buildNativeCjkFlexLayoutUnits = (
  spans: NativeSentenceTokenSpan[],
): NativeCjkFlexLayoutUnit[] => {
  if (!spans.some((span) => containsCjk(span.text))) {
    return spans.map((span) => createUnit([span]));
  }

  const fragments = spans.flatMap(splitSpanForCjkLayout);
  const units: NativeCjkFlexLayoutUnit[] = [];
  let pendingOpeningSpans: NativeSentenceTokenSpan[] = [];

  const flushPendingOpeningSpans = () => {
    if (!pendingOpeningSpans.length) return;
    units.push(createUnit(pendingOpeningSpans));
    pendingOpeningSpans = [];
  };

  fragments.forEach((fragment) => {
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
