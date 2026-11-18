import { resolveReadingLookupText } from "@lumoralingo/shared";
import type { NativeSentenceTokenSpan } from "./types";
import {
  buildNativePunctuationFlexLayoutUnits,
  type NativeSentenceFlexLayoutUnit,
} from "./punctuationFlexLayout";

export type NativeCjkFlexLayoutUnit = NativeSentenceFlexLayoutUnit;

const CJK_CHARACTER_PATTERN =
  /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const COMBINING_MARK_PATTERN = /\p{Mark}/u;
const MAX_CJK_CHARACTERS_PER_UNIT = 2;

const containsCjk = (text: string): boolean => CJK_CHARACTER_PATTERN.test(text);

const resolveFragmentLookupText = (
  span: NativeSentenceTokenSpan,
  fragmentText: string,
): string | undefined =>
  resolveReadingLookupText(fragmentText, span.lookupText);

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

/**
 * Adds bounded CJK wrap opportunities and binds punctuation in every script.
 * Latin-only rows also need the same opening/closing punctuation grouping;
 * highlight/lookup Text hosts, token keys and source offsets stay unchanged.
 */
export const buildNativeCjkFlexLayoutUnits = (
  spans: NativeSentenceTokenSpan[],
): NativeCjkFlexLayoutUnit[] => {
  return buildNativePunctuationFlexLayoutUnits(
    spans.flatMap(splitSpanForCjkLayout),
  );
};
