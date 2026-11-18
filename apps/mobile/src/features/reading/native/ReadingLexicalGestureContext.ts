import { createContext } from "react";

// Only ordinary text Reading opts in; shared sentences in other modes do not.
export interface ReadingLexicalGestures {
  markKnown: (text: string) => void;
  lookup: (
    text: string,
    sentence: string,
    sentenceIndex: number,
    keyWord?: string,
  ) => void;
}
export const ReadingLexicalGestureContext =
  createContext<ReadingLexicalGestures | null>(null);
