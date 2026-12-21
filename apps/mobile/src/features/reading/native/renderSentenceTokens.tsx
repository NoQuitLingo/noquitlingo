import {
  buildReadingSentenceSpans,
  normalizePhrase,
  type ReadingSentenceOptions,
} from "@lumoralingo/shared";
import type { NativeSentenceTokenSpan } from "./types";

/** Keep source geometry and host keys stable when decorations arrive. */
export const buildNativeSentenceTokenSpans = (
  options: ReadingSentenceOptions,
): NativeSentenceTokenSpan[] =>
  buildReadingSentenceSpans(options).map((span) => {
    const {
      text,
      start,
      end,
      tokenIndex,
      wordIndex,
      variant,
      lookupText,
      lookupGroupStart,
      continuesFromPrevious,
      continuesToNext,
    } = span;
    const isWord = wordIndex !== undefined;
    const kind = isWord ? "word" : /\S/.test(text) ? "tok" : "ws";
    return {
      key: `${kind}-${tokenIndex}`,
      text,
      variant,
      lookupText,
      keyWord: span.keyWord
        ? normalizePhrase(
            span.keyWord,
            options.learningLanguage ?? undefined,
          ) || undefined
        : undefined,
      isWord,
      tokenIndex,
      wordIndex,
      charStart: start,
      charEnd: end,
      lookupGroupStart,
      continuesFromPrevious,
      continuesToNext,
    };
  });
