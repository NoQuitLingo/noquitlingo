import { apiPost, apiPut } from "../auth";

export const proficiencyApi = {
  async updateWordStatus(
    word: string,
    status: "mastered" | "known" | "learning",
  ) {
    return apiPut("/api/proficiency/word", { word, status });
  },

  async sweep(sweptWords: string[], inspectedWords: string[]) {
    return apiPost("/api/proficiency/sweep", {
      swept_words: sweptWords,
      inspected_words: inspectedWords,
    });
  },
};
