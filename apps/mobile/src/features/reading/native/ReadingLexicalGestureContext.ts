import { createContext } from "react";

// Only ordinary text Reading opts in; shared sentences in other modes do not.
export const ReadingLexicalGestureContext = createContext<
  ((text: string) => void) | null
>(null);
