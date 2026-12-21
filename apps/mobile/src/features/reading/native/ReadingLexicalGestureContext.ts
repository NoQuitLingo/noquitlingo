import { createContext } from "react";

// Review reuses double-tap without opting into ordinary marker/long-press actions.
export interface ReadingLexicalGestures {
  markKnown: (text: string) => void;
  getReviewKey?: () => string | undefined;
  lookup?: (
    text: string,
    sentence: string,
    sentenceIndex: number,
    keyWord?: string,
  ) => void;
}
export const ReadingLexicalGestureContext =
  createContext<ReadingLexicalGestures | null>(null);
