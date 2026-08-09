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

export const lexicalMasteryApi = {
  async set(
    payload: SetLexicalMasteryRequest,
  ): Promise<LexicalMasteryResponse> {
    return apiPut("/api/vocabulary/mastery", payload);
  },
};
