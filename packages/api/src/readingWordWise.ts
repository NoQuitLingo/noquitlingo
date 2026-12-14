import type { LearningLanguage } from "@lumoralingo/language-core";
import { apiPost } from "./auth";
import type { components } from "./schema";

export type WordWiseTarget = components["schemas"]["WordWiseTarget"];
export type WordWiseResponse = components["schemas"]["WordWiseResponse"];
export type WordWiseClient = (
  items: WordWiseTarget[],
  signal: AbortSignal,
) => Promise<WordWiseResponse>;

export const requestReadingWordWise = (
  items: WordWiseTarget[],
  signal: AbortSignal,
  learningLanguage: LearningLanguage,
  contentLanguage: string,
) =>
  apiPost(
    "/api/reading/wordwise",
    {
      items,
      learning_language: learningLanguage,
      content_language: contentLanguage,
    },
    { signal },
  ) as Promise<WordWiseResponse>;
