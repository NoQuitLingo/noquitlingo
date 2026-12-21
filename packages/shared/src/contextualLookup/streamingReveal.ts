import { useEffect, useRef, useState } from "react";

export const STREAMING_REVEAL_INTERVAL_MS = 40;
export const STREAMING_REVEAL_WORDS_PER_TICK = 6;
export const STREAMING_FADE_DURATION_MS = 760;
export const STREAMING_FADE_INITIAL_OPACITY = 0.06;
export const STREAMING_TAIL_SETTLE_STEPS =
  Math.ceil(STREAMING_FADE_DURATION_MS / STREAMING_REVEAL_INTERVAL_MS) + 1;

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

interface PacedRevealRange {
  age: number;
  end: number;
  start: number;
}

interface PacedRevealState {
  ranges: PacedRevealRange[];
  visibleText: string;
}

function findNextRevealEnd(text: string, from: number): number {
  const remainingPlan = createStreamingRevealPlan(
    text,
    from,
    Math.max(1, text.length),
  );
  if (remainingPlan.length === 0) return text.length;

  const nextRange =
    remainingPlan[
      Math.min(STREAMING_REVEAL_WORDS_PER_TICK, remainingPlan.length) - 1
    ];
  return Math.max(from, nextRange.end);
}

function createInitialRevealState(
  targetText: string,
  isStreaming: boolean,
): PacedRevealState {
  if (!isStreaming || !targetText) {
    return { ranges: [], visibleText: targetText };
  }

  const end = findNextRevealEnd(targetText, 0);
  return {
    ranges: end > 0 ? [{ age: 0, start: 0, end }] : [],
    visibleText: targetText.slice(0, end),
  };
}

function advanceRevealState(
  state: PacedRevealState,
  targetText: string,
  isStreaming: boolean,
): PacedRevealState {
  if (!targetText.startsWith(state.visibleText)) {
    return createInitialRevealState(targetText, isStreaming);
  }

  let didChange = false;
  let ranges = state.ranges;
  if (ranges.length > 0) {
    ranges = ranges
      .map((range) => ({ ...range, age: range.age + 1 }))
      .filter((range) => range.age <= STREAMING_TAIL_SETTLE_STEPS);
    didChange = true;
  }

  let visibleText = state.visibleText;
  if (visibleText.length < targetText.length) {
    const start = visibleText.length;
    const end = findNextRevealEnd(targetText, start);
    if (end > start) {
      visibleText = targetText.slice(0, end);
      ranges = [...ranges, { age: 0, start, end }];
      didChange = true;
    }
  }

  return didChange ? { ranges, visibleText } : state;
}

/** Decouples visual reveal timing from irregular provider/network chunks. */
export function usePacedStreamingTextReveal({
  text,
  isStreaming,
  paceOnMount = false,
}: {
  text: string;
  isStreaming: boolean;
  /** A live response can arrive with its terminal event before the first render. */
  paceOnMount?: boolean;
}): StreamingTextReveal {
  const targetText = getStreamingVisibleText(text, isStreaming);
  const targetTextRef = useRef(targetText);
  const isStreamingRef = useRef(isStreaming);
  targetTextRef.current = targetText;
  isStreamingRef.current = isStreaming;

  const [revealState, setRevealState] = useState(() =>
    createInitialRevealState(targetText, isStreaming || paceOnMount),
  );
  const needsReset = !targetText.startsWith(revealState.visibleText);
  const hasBufferedText = revealState.visibleText.length < targetText.length;
  const shouldPace =
    isStreaming ||
    needsReset ||
    hasBufferedText ||
    revealState.ranges.length > 0;

  useEffect(() => {
    if (!shouldPace) return;

    const timer = setTimeout(() => {
      setRevealState((state) =>
        advanceRevealState(
          state,
          targetTextRef.current,
          isStreamingRef.current,
        ),
      );
    }, STREAMING_REVEAL_INTERVAL_MS);

    // Wait for this update to commit before scheduling another visual step.
    return () => clearTimeout(timer);
  }, [hasBufferedText, needsReset, revealState, shouldPace]);

  return {
    visibleText: revealState.visibleText,
    revealPlan: revealState.ranges.map(({ age, end, start }) => ({
      end,
      start,
      step: age,
    })),
  };
}
