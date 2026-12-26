import React from "react";

import type {
  ContentBlock,
  ContentInlineSpan,
  ContentSentenceSpan,
} from "../types";

const clamp = (value: number, minimum: number, maximum: number): number =>
  Math.min(Math.max(value, minimum), maximum);

const isSafeHref = (href: string): boolean =>
  href.startsWith("#") ||
  href.startsWith("/") ||
  href.startsWith("./") ||
  href.startsWith("../") ||
  /^https?:\/\//i.test(href);

export function resolveSentenceSpans(
  block: ContentBlock,
): ContentSentenceSpan[] {
  const sentences = block.sentences || [];
  const explicit = block.sentence_spans || [];
  if (explicit.length === sentences.length) {
    return explicit;
  }

  const text = block.text || sentences.join(" ");
  let cursor = 0;
  return sentences.map((sentence) => {
    const found = text.indexOf(sentence, cursor);
    const start = found >= 0 ? found : cursor;
    const end = start + sentence.length;
    cursor = end;
    return { start, end };
  });
}

export function sliceInlineSpans(
  spans: ContentInlineSpan[] | undefined,
  start: number,
  end: number,
): ContentInlineSpan[] {
  if (!spans?.length || end < start) return [];

  const result: ContentInlineSpan[] = [];
  for (const span of spans) {
    const spanStart = Number(span.start);
    const spanEnd = Number(span.end);
    if (!Number.isFinite(spanStart) || !Number.isFinite(spanEnd)) continue;

    if (span.kind === "hard_break") {
      if (spanStart < start || spanStart > end || spanEnd < start) continue;
      result.push({
        ...span,
        start: clamp(spanStart, start, end) - start,
        end: clamp(Math.max(spanEnd, spanStart), start, end) - start,
      });
      continue;
    }

    const overlapStart = Math.max(start, spanStart);
    const overlapEnd = Math.min(end, spanEnd);
    if (overlapEnd <= overlapStart) continue;
    result.push({
      ...span,
      start: overlapStart - start,
      end: overlapEnd - start,
    });
  }
  return result;
}

export function getSentenceInlineSpans(
  block: ContentBlock,
  sentenceIndex: number,
): ContentInlineSpan[] {
  const sentenceSpan = resolveSentenceSpans(block)[sentenceIndex];
  if (!sentenceSpan) return [];
  return sliceInlineSpans(
    block.inline_spans,
    sentenceSpan.start,
    sentenceSpan.end,
  );
}

function wrapSemantic(
  span: ContentInlineSpan,
  child: React.ReactNode,
  key: string,
): React.ReactNode {
  const attributes = span.attributes || {};
  switch (span.kind) {
    case "playback-word":
      return (
        <mark
          key={key}
          data-active-transcript-span="true"
          className="rounded bg-action-primary-bg/20 text-inherit"
        >
          {child}
        </mark>
      );
    case "superscript":
      return <sup key={key}>{child}</sup>;
    case "subscript":
      return <sub key={key}>{child}</sub>;
    case "strong":
      return <strong key={key}>{child}</strong>;
    case "emphasis":
      return <em key={key}>{child}</em>;
    case "code":
    case "math":
      return <code key={key}>{child}</code>;
    case "underline":
      return <u key={key}>{child}</u>;
    case "strikethrough":
      return <s key={key}>{child}</s>;
    case "ruby":
      return <ruby key={key}>{child}</ruby>;
    case "ruby_annotation":
      return <rt key={key}>{child}</rt>;
    case "footnote_reference":
      return (
        <sup key={key} data-epub-footnote-reference="true">
          {child}
        </sup>
      );
    case "link": {
      const href = String(attributes.href || "");
      return (
        <a
          key={key}
          href={isSafeHref(href) ? href : undefined}
          data-epub-link="true"
          rel={/^https?:\/\//i.test(href) ? "noopener noreferrer" : undefined}
          target={/^https?:\/\//i.test(href) ? "_blank" : undefined}
        >
          {child}
        </a>
      );
    }
    default:
      return (
        <span key={key} data-epub-inline={span.kind}>
          {child}
        </span>
      );
  }
}

function renderSemanticSegment(
  text: string,
  rangeStart: number,
  rangeEnd: number,
  spans: ContentInlineSpan[],
  keyPrefix: string,
): React.ReactNode[] {
  if (rangeEnd <= rangeStart) return [];
  const boundaries = new Set<number>([rangeStart, rangeEnd]);
  spans.forEach((span) => {
    if (span.kind === "hard_break") return;
    const start = clamp(span.start, rangeStart, rangeEnd);
    const end = clamp(span.end, rangeStart, rangeEnd);
    if (end > start) {
      boundaries.add(start);
      boundaries.add(end);
    }
  });
  const ordered = [...boundaries].sort((a, b) => a - b);
  const result: React.ReactNode[] = [];
  for (let index = 0; index < ordered.length - 1; index += 1) {
    const start = ordered[index];
    const end = ordered[index + 1];
    if (end <= start) continue;
    const active = spans
      .filter(
        (span) =>
          span.kind !== "hard_break" && span.start <= start && span.end >= end,
      )
      .sort((left, right) =>
        left.start !== right.start
          ? left.start - right.start
          : right.end - left.end,
      );
    let node: React.ReactNode = text.slice(start, end);
    for (let spanIndex = active.length - 1; spanIndex >= 0; spanIndex -= 1) {
      node = wrapSemantic(
        active[spanIndex],
        node,
        `${keyPrefix}-semantic-${index}-${spanIndex}`,
      );
    }
    result.push(
      <React.Fragment key={`${keyPrefix}-text-${start}-${end}`}>
        {node}
      </React.Fragment>,
    );
  }
  return result;
}

/** Render one substring while retaining EPUB inline semantics and hard breaks. */
export function renderInlineTextRange(
  text: string,
  spans: ContentInlineSpan[] | undefined,
  start = 0,
  end = text.length,
  keyPrefix = "rich",
): React.ReactNode {
  const safeStart = clamp(start, 0, text.length);
  const safeEnd = clamp(end, safeStart, text.length);
  if (!spans?.length) return text.slice(safeStart, safeEnd);

  const relevant = spans.filter((span) => {
    if (span.kind === "hard_break") {
      const ownsBoundary =
        span.start >= safeStart &&
        (span.start < safeEnd ||
          (span.start === text.length && safeEnd === text.length));
      return ownsBoundary && span.end >= safeStart;
    }
    return span.end > safeStart && span.start < safeEnd;
  });
  const hardBreaks = relevant
    .filter((span) => span.kind === "hard_break")
    .sort((left, right) => left.start - right.start || left.end - right.end);
  const result: React.ReactNode[] = [];
  let cursor = safeStart;
  hardBreaks.forEach((hardBreak, index) => {
    const breakStart = clamp(hardBreak.start, cursor, safeEnd);
    result.push(
      ...renderSemanticSegment(
        text,
        cursor,
        breakStart,
        relevant,
        `${keyPrefix}-before-${index}`,
      ),
    );
    result.push(
      <br key={`${keyPrefix}-br-${index}`} data-epub-hard-break="true" />,
    );
    cursor = clamp(Math.max(hardBreak.end, breakStart), breakStart, safeEnd);
  });
  result.push(
    ...renderSemanticSegment(
      text,
      cursor,
      safeEnd,
      relevant,
      `${keyPrefix}-tail`,
    ),
  );
  return result;
}
