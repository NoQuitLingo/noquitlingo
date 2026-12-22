import type {
  ContentBlock,
  ContentInlineSpan,
  ContentSentenceSpan,
} from "@noquitlingo/shared";
import type { NativeSentenceTokenSpan } from "./types";

export interface NativeInlineTextRun {
  key: string;
  text: string;
  inlineSemantics: string[];
  hardBreak?: boolean;
}

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(Math.max(value, minimum), maximum);

export const resolveNativeSentenceSpans = (
  block: ContentBlock,
): ContentSentenceSpan[] => {
  const sentences = block.sentences || [];
  const explicit = block.sentence_spans || [];
  if (explicit.length === sentences.length) return explicit;

  const text = block.text || sentences.join(" ");
  let cursor = 0;
  return sentences.map((sentence) => {
    const found = text.indexOf(sentence, cursor);
    const start = found >= 0 ? found : cursor;
    const end = start + sentence.length;
    cursor = end;
    return { start, end };
  });
};

export const sliceNativeInlineSpans = (
  spans: ContentInlineSpan[] | undefined,
  start: number,
  end: number,
): ContentInlineSpan[] => {
  if (!spans?.length || end < start) return [];
  return spans.flatMap((span) => {
    const spanStart = Number(span.start);
    const spanEnd = Number(span.end);
    if (!Number.isFinite(spanStart) || !Number.isFinite(spanEnd)) return [];
    if (span.kind === "hard_break") {
      if (spanStart < start || spanStart > end || spanEnd < start) return [];
      return [
        {
          ...span,
          start: clamp(spanStart, start, end) - start,
          end: clamp(Math.max(spanEnd, spanStart), start, end) - start,
        },
      ];
    }
    const overlapStart = Math.max(start, spanStart);
    const overlapEnd = Math.min(end, spanEnd);
    if (overlapEnd <= overlapStart) return [];
    return [
      {
        ...span,
        start: overlapStart - start,
        end: overlapEnd - start,
      },
    ];
  });
};

export const getNativeSentenceInlineSpans = (
  block: ContentBlock,
  sentenceIndex: number,
): ContentInlineSpan[] => {
  if (!block.inline_spans?.length) return [];
  const sentenceSpan = resolveNativeSentenceSpans(block)[sentenceIndex];
  if (!sentenceSpan) return [];
  return sliceNativeInlineSpans(
    block.inline_spans,
    sentenceSpan.start,
    sentenceSpan.end,
  );
};

/** Prepare all paragraph slices once, preserving the source inline-span order. */
export const buildNativeBlockSentenceInlineSpans = (
  block: ContentBlock,
): ContentInlineSpan[][] => {
  const inlineSpans = block.inline_spans;
  if (!inlineSpans?.length || !block.sentences?.length) return [];

  const sentences = resolveNativeSentenceSpans(block);
  const ordered = sentences.every(
    (span, index) =>
      Number.isFinite(span.start) &&
      Number.isFinite(span.end) &&
      span.end >= span.start &&
      (index === 0 || sentences[index - 1].end <= span.start),
  );
  if (!ordered) {
    // Preserve the existing slicing policy for unusual explicit overlapping or
    // out-of-order ranges instead of applying an invalid binary-search index.
    return sentences.map((span) =>
      sliceNativeInlineSpans(inlineSpans, span.start, span.end),
    );
  }

  const result: ContentInlineSpan[][] = sentences.map(() => []);
  for (const span of inlineSpans) {
    const start = Number(span.start);
    const end = Number(span.end);
    if (!Number.isFinite(start) || !Number.isFinite(end)) continue;
    // A hard break belongs only to ranges containing its start (including a
    // shared boundary), not every sentence overlapped by its consumed text.
    const lastPosition = span.kind === "hard_break" ? start : end;
    if (lastPosition < start) continue;
    let low = 0;
    let high = sentences.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if (sentences[middle].end < start) low = middle + 1;
      else high = middle;
    }
    for (
      let index = low;
      index < sentences.length && sentences[index].start <= lastPosition;
      index += 1
    ) {
      const sentence = sentences[index];
      result[index].push(
        ...sliceNativeInlineSpans([span], sentence.start, sentence.end),
      );
    }
  }
  return result;
};

const semanticKindsForRange = (
  spans: ContentInlineSpan[],
  start: number,
  end: number,
): string[] =>
  spans
    .filter(
      (span) =>
        span.kind !== "hard_break" && span.start <= start && span.end >= end,
    )
    .sort((left, right) =>
      left.start !== right.start
        ? left.start - right.start
        : right.end - left.end,
    )
    .map((span) => span.kind);

export const buildNativeInlineTextRuns = (
  text: string,
  spans: ContentInlineSpan[] | undefined,
  keyPrefix = "inline",
): NativeInlineTextRun[] => {
  if (!text) return [];
  if (!spans?.length) {
    return [{ key: `${keyPrefix}:0`, text, inlineSemantics: [] }];
  }

  const boundaries = new Set<number>([0, text.length]);
  const hardBreaks = spans
    .filter((span) => span.kind === "hard_break")
    .sort((left, right) => left.start - right.start || left.end - right.end);
  spans.forEach((span) => {
    boundaries.add(clamp(span.start, 0, text.length));
    boundaries.add(clamp(span.end, 0, text.length));
  });
  const ordered = [...boundaries].sort((left, right) => left - right);
  const runs: NativeInlineTextRun[] = [];
  let hardBreakIndex = 0;
  for (let index = 0; index < ordered.length - 1; index += 1) {
    const start = ordered[index];
    const end = ordered[index + 1];
    while (
      hardBreakIndex < hardBreaks.length &&
      hardBreaks[hardBreakIndex].start === start
    ) {
      runs.push({
        key: `${keyPrefix}:br:${hardBreakIndex}`,
        text: "\n",
        inlineSemantics: [],
        hardBreak: true,
      });
      hardBreakIndex += 1;
    }
    const coveredByBreak = hardBreaks.some(
      (span) => span.start <= start && span.end >= end && span.end > span.start,
    );
    if (end > start && !coveredByBreak) {
      runs.push({
        key: `${keyPrefix}:${start}:${end}`,
        text: text.slice(start, end),
        inlineSemantics: semanticKindsForRange(spans, start, end),
      });
    }
  }
  while (hardBreakIndex < hardBreaks.length) {
    runs.push({
      key: `${keyPrefix}:br:${hardBreakIndex}`,
      text: "\n",
      inlineSemantics: [],
      hardBreak: true,
    });
    hardBreakIndex += 1;
  }
  return runs;
};

export const applyInlineSemanticsToNativeTokens = (
  tokens: NativeSentenceTokenSpan[],
  spans: ContentInlineSpan[] | undefined,
): NativeSentenceTokenSpan[] => {
  if (!spans?.length) return tokens;
  const result: NativeSentenceTokenSpan[] = [];
  const emittedHardBreaks = new Set<number>();

  tokens.forEach((token) => {
    const tokenStart = token.charStart ?? 0;
    const tokenEnd = token.charEnd ?? tokenStart + token.text.length;
    const boundaries = new Set<number>([tokenStart, tokenEnd]);
    spans.forEach((span) => {
      if (span.start > tokenStart && span.start < tokenEnd)
        boundaries.add(span.start);
      if (span.end > tokenStart && span.end < tokenEnd)
        boundaries.add(span.end);
    });
    const ordered = [...boundaries].sort((left, right) => left - right);

    for (let index = 0; index < ordered.length - 1; index += 1) {
      const start = ordered[index];
      const end = ordered[index + 1];
      spans.forEach((span, spanIndex) => {
        if (
          span.kind === "hard_break" &&
          span.start === start &&
          !emittedHardBreaks.has(spanIndex)
        ) {
          emittedHardBreaks.add(spanIndex);
          result.push({
            key: `${token.key}:br:${spanIndex}`,
            text: "",
            variant: "plain",
            hardBreak: true,
            charStart: span.start,
            charEnd: span.end,
          });
        }
      });
      const coveredByBreak = spans.some(
        (span) =>
          span.kind === "hard_break" &&
          span.start <= start &&
          span.end >= end &&
          span.end > span.start,
      );
      if (coveredByBreak || end <= start) continue;
      const hardBreakAtStart = spans.some(
        (span) => span.kind === "hard_break" && span.start === start,
      );
      const hardBreakAtEnd = spans.some(
        (span) => span.kind === "hard_break" && span.start === end,
      );
      result.push({
        ...token,
        key: `${token.key}:${start}:${end}`,
        text: token.text.slice(start - tokenStart, end - tokenStart),
        charStart: start,
        charEnd: end,
        continuesFromPrevious:
          !hardBreakAtStart &&
          (index > 0 || Boolean(token.continuesFromPrevious)),
        continuesToNext:
          !hardBreakAtEnd &&
          (index < ordered.length - 2 || Boolean(token.continuesToNext)),
        inlineSemantics: semanticKindsForRange(spans, start, end),
      });
    }
  });

  spans.forEach((span, spanIndex) => {
    if (span.kind !== "hard_break" || emittedHardBreaks.has(spanIndex)) return;
    const insertionIndex = result.findIndex(
      (token) => (token.charStart ?? Number.POSITIVE_INFINITY) >= span.start,
    );
    const hardBreak: NativeSentenceTokenSpan = {
      key: `hard-break:${spanIndex}:${span.start}`,
      text: "",
      variant: "plain",
      hardBreak: true,
      charStart: span.start,
      charEnd: span.end,
    };
    if (insertionIndex < 0) result.push(hardBreak);
    else result.splice(insertionIndex, 0, hardBreak);
  });
  return result;
};
