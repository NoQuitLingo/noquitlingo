import { describe, expect, it } from "vitest";
import { getDictionaryModalResetToken } from "./dictionaryModalState";

describe("getDictionaryModalResetToken", () => {
  it("changes when the modal opens for the same lookup", () => {
    const closed = getDictionaryModalResetToken({
      visible: false,
      selectedWord: "clarity",
      currentSentenceContext: "Clarity matters.",
    });
    const open = getDictionaryModalResetToken({
      visible: true,
      selectedWord: "clarity",
      currentSentenceContext: "Clarity matters.",
    });

    expect(open).not.toBe(closed);
  });

  it("changes when a new word is selected while the modal is open", () => {
    const current = getDictionaryModalResetToken({
      visible: true,
      selectedWord: "clarity",
      currentSentenceContext: "Clarity matters.",
    });
    const next = getDictionaryModalResetToken({
      visible: true,
      selectedWord: "focus",
      currentSentenceContext: "Clarity matters.",
    });

    expect(next).not.toBe(current);
  });

  it("changes when the same word is opened in a different sentence context", () => {
    const current = getDictionaryModalResetToken({
      visible: true,
      selectedWord: "clarity",
      currentSentenceContext: "Clarity matters.",
    });
    const next = getDictionaryModalResetToken({
      visible: true,
      selectedWord: "clarity",
      currentSentenceContext: "Clarity wins the argument.",
    });

    expect(next).not.toBe(current);
  });

  it("stays stable when the lookup session inputs are unchanged", () => {
    expect(
      getDictionaryModalResetToken({
        visible: true,
        selectedWord: "clarity",
        currentSentenceContext: "Clarity matters.",
      }),
    ).toBe(
      getDictionaryModalResetToken({
        visible: true,
        selectedWord: "clarity",
        currentSentenceContext: "Clarity matters.",
      }),
    );
  });
});
