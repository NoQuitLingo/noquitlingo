import { apiPut } from "../auth";

export interface SetLexicalMasteryRequest {
  text: string;
  mastered: boolean;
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
