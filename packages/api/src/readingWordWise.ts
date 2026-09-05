import { apiPost } from "./auth";
import type { components } from "./schema";

export type WordWiseTarget = components["schemas"]["WordWiseTarget"];
export type WordWiseResponse = components["schemas"]["WordWiseResponse"];
export type WordWiseClient = (
  items: WordWiseTarget[],
  signal: AbortSignal,
) => Promise<WordWiseResponse>;

export const requestReadingWordWise: WordWiseClient = (items, signal) =>
  apiPost(
    "/api/reading/wordwise",
    { items },
    { signal },
  ) as Promise<WordWiseResponse>;
