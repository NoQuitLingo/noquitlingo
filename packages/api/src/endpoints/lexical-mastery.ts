import { apiPut } from "../auth";
import type { components } from "../schema";

export type ReadingMasteryTarget =
  components["schemas"]["ReadingMasteryTarget"];

export interface SetLexicalMasteryRequest {
  text: string;
  mastered: boolean;
  reading_target?: ReadingMasteryTarget;
}

export interface LexicalMasteryResponse {
  canonical_text: string;
  item_type: "word" | "phrase";
  mastered: boolean;
}

let localMastery:
  | ((payload: SetLexicalMasteryRequest) => Promise<LexicalMasteryResponse>)
  | undefined;
export function bindLocalLexicalMastery(
  writer: NonNullable<typeof localMastery>,
) {
  localMastery = writer;
  return () => {
    if (localMastery === writer) localMastery = undefined;
  };
}

export const lexicalMasteryApi = {
  async set(
    payload: SetLexicalMasteryRequest,
  ): Promise<LexicalMasteryResponse> {
    if (localMastery) return localMastery(payload);
    return apiPut("/api/vocabulary/mastery", payload);
  },
};
