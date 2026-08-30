import { useRef } from "react";

const DEFAULT_MAX_REVEAL_STEPS = 12;

export interface StreamingRevealRange {
  start: number;
  end: number;
  step: number;
}

export interface StreamingRevealPiece {
  text: string;
  revealStep: number | null;
}

export interface StreamingTextReveal {
  visibleText: string;
  revealPlan: StreamingRevealRange[];
}

interface UseStreamingTextRevealOptions {
  text: string;
  isStreaming: boolean;
  resetKey: string;
  maxRevealSteps?: number;
}

function isCjkCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0);
  if (codePoint === undefined) return false;

  return (
    (codePoint >= 0x3400 && codePoint <= 0x4dbf) ||
    (codePoint >= 0x4e00 && codePoint <= 0x9fff) ||
    (codePoint >= 0xf900 && codePoint <= 0xfaff) ||
    (codePoint >= 0x3040 && codePoint <= 0x30ff) ||
    (codePoint >= 0xac00 && codePoint <= 0xd7af)
  );
}

function isLatinWordCharacter(character: string): boolean {
  const codePoint = character.codePointAt(0);
  if (codePoint === undefined) return false;

  return (
    (codePoint >= 0x30 && codePoint <= 0x39) ||
    (codePoint >= 0x41 && codePoint <= 0x5a) ||
    (codePoint >= 0x61 && codePoint <= 0x7a) ||
    (codePoint >= 0xc0 && codePoint <= 0x24f)
  );
}

function isWordJoiner(character: string): boolean {
  return character === "'" || character === "’" || character === "-";
}

function stripDanglingMarkdownOpeners(text: string): string {
  let next = text;
  const danglingOpener = /(?:\*\*|__|~~|`{1,3}|\[)$/;

  while (danglingOpener.test(next)) {
    next = next.replace(danglingOpener, "");
  }

  return next;
}

/**
 * Keeps an unfinished Latin word out of the rendered Markdown tree while a
 * stream is active. Provider chunks are transport details and may split a word
 * anywhere; waiting for its delimiter prevents fragments such as "under" and
 * "stand" from being animated as separate words.
 */
export function getStreamingVisibleText(
  text: string,
  isStreaming: boolean,
): string {
  if (!isStreaming || text.length === 0) return text;

  const lastCharacter = text.at(-1) || "";
  if (!isLatinWordCharacter(lastCharacter)) return text;

  let wordStart = text.length - lastCharacter.length;
  while (wordStart > 0) {
    const previousCharacter = text[wordStart - 1];
    if (
      !isLatinWordCharacter(previousCharacter) &&
      !isWordJoiner(previousCharacter)
    ) {
      break;
    }
    wordStart -= 1;
  }

  return stripDanglingMarkdownOpeners(text.slice(0, wordStart));
}

interface WordAnchor {
  start: number;
  end: number;
}

function findWordAnchors(text: string, from: number): WordAnchor[] {
  const anchors: WordAnchor[] = [];
  let index = Math.max(0, Math.min(from, text.length));

  while (index < text.length) {
    const character = String.fromCodePoint(text.codePointAt(index)!);
    const width = character.length;

    if (isCjkCharacter(character)) {
      anchors.push({ start: index, end: index + width });
      index += width;
      continue;
    }

    if (isLatinWordCharacter(character)) {
      const start = index;
      index += width;
      while (index < text.length) {
        const next = String.fromCodePoint(text.codePointAt(index)!);
        if (!isLatinWordCharacter(next) && !isWordJoiner(next)) break;
        index += next.length;
      }
      anchors.push({ start, end: index });
      continue;
    }

    index += width;
  }

  return anchors;
}

/**
 * Maps newly appended raw Markdown text to a small, bounded number of visual
 * reveal steps. Separators and Markdown markers stay attached to their nearby
 * word, and large cached responses never create an unbounded animation queue.
 */
export function createStreamingRevealPlan(
  text: string,
  freshFrom: number,
  maxRevealSteps = DEFAULT_MAX_REVEAL_STEPS,
): StreamingRevealRange[] {
  const boundedStepCount = Math.max(1, Math.floor(maxRevealSteps));
  const start = Math.max(0, Math.min(freshFrom, text.length));
  const anchors = findWordAnchors(text, start);
  if (anchors.length === 0) return [];

  const ranges: StreamingRevealRange[] = anchors.map((anchor, index) => ({
    start: index === 0 ? start : anchor.start,
    end: index + 1 < anchors.length ? anchors[index + 1].start : text.length,
    step:
      anchors.length <= boundedStepCount
        ? index
        : Math.min(
            boundedStepCount - 1,
            Math.floor((index * boundedStepCount) / anchors.length),
          ),
  }));

  return ranges.reduce<StreamingRevealRange[]>((merged, range) => {
    const previous = merged.at(-1);
    if (
      previous &&
      previous.step === range.step &&
      previous.end === range.start
    ) {
      previous.end = range.end;
    } else {
      merged.push({ ...range });
    }
    return merged;
  }, []);
}

/** Splits a rendered text node by raw-source reveal ranges. */
export function splitStreamingRevealPieces(
  text: string,
  sourceStart: number,
  revealPlan: readonly StreamingRevealRange[],
): StreamingRevealPiece[] {
  if (text.length === 0) return [];

  const sourceEnd = sourceStart + text.length;
  const pieces: StreamingRevealPiece[] = [];
  let cursor = sourceStart;

  const append = (
    pieceText: string,
    revealStep: number | null,
    mergeWithPrevious = true,
  ) => {
    if (!pieceText) return;
    const previous = pieces.at(-1);
    if (mergeWithPrevious && previous?.revealStep === revealStep) {
      previous.text += pieceText;
    } else {
      pieces.push({ text: pieceText, revealStep });
    }
  };

  for (const range of revealPlan) {
    if (range.end <= sourceStart) continue;
    if (range.start >= sourceEnd) break;

    const intersectionStart = Math.max(cursor, range.start, sourceStart);
    const intersectionEnd = Math.min(sourceEnd, range.end);

    if (intersectionStart > cursor) {
      append(
        text.slice(cursor - sourceStart, intersectionStart - sourceStart),
        null,
      );
    }
    if (intersectionEnd > intersectionStart) {
      append(
        text.slice(
          intersectionStart - sourceStart,
          intersectionEnd - sourceStart,
        ),
        range.step,
        false,
      );
      cursor = intersectionEnd;
    }
  }

  if (cursor < sourceEnd) {
    append(text.slice(cursor - sourceStart), null);
  }

  return pieces;
}

/**
 * Retains previous reveal ranges when text is appended. Existing animated
 * nodes therefore finish in place instead of being replaced by static text
 * when a faster stream chunk arrives.
 */
export function useStreamingTextReveal({
  text,
  isStreaming,
  resetKey,
  maxRevealSteps = DEFAULT_MAX_REVEAL_STEPS,
}: UseStreamingTextRevealOptions): StreamingTextReveal {
  const visibleText = getStreamingVisibleText(text, isStreaming);
  const renderedRef = useRef<{
    resetKey: string;
    visibleText: string;
    maxRevealSteps: number;
    value: StreamingTextReveal;
  } | null>(null);

  if (
    renderedRef.current?.resetKey !== resetKey ||
    renderedRef.current.visibleText !== visibleText ||
    renderedRef.current.maxRevealSteps !== maxRevealSteps
  ) {
    const previous = renderedRef.current;
    const isAppend =
      previous?.resetKey === resetKey &&
      previous.maxRevealSteps === maxRevealSteps &&
      visibleText.startsWith(previous.visibleText);
    const freshFrom = isAppend ? previous.visibleText.length : 0;
    const freshPlan = createStreamingRevealPlan(
      visibleText,
      freshFrom,
      maxRevealSteps,
    );
    renderedRef.current = {
      resetKey,
      visibleText,
      maxRevealSteps,
      value: {
        visibleText,
        revealPlan: isAppend
          ? [...previous.value.revealPlan, ...freshPlan]
          : freshPlan,
      },
    };
  }

  return renderedRef.current.value;
}
