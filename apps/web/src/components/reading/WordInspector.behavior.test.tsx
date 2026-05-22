import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getWordUsages } from "../../api/client";
import WordInspector from "./WordInspector";

vi.mock("../../api/client", () => ({
  getWordContexts: vi.fn().mockResolvedValue([]),
  getWordUsages: vi.fn().mockResolvedValue([]),
}));

const baseProps = {
  selectedWord: "tenacious",
  inspectorData: { found: false },
  isInspecting: false,
  onClose: vi.fn(),
  onPlayAudio: vi.fn(),
  onMarkAsKnown: vi.fn(),
  currentSentenceContext: "She remained tenacious during practice.",
};

describe("WordInspector behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("marks the selected word through the visible footer action", async () => {
    const user = userEvent.setup();
    const onMarkAsKnown = vi.fn();

    render(<WordInspector {...baseProps} onMarkAsKnown={onMarkAsKnown} />);

    await user.click(screen.getByRole("button", { name: /mark known/i }));

    expect(onMarkAsKnown).toHaveBeenCalledWith("tenacious");
  });

  it("loads usages only after opening the usages tab with current-book scope", async () => {
    const user = userEvent.setup();

    render(
      <WordInspector
        {...baseProps}
        inspectorData={{ found: true, ldoce: { found: true, entries: [] } }}
        lookupSourceMeta={{ sourceType: "epub", sourceId: "epub:book-a@u2:3" }}
      />,
    );

    expect(getWordUsages).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: /usages/i }));

    await waitFor(() => {
      expect(getWordUsages).toHaveBeenCalledWith("tenacious", {
        limit: 10,
        excludeSentence: "She remained tenacious during practice.",
        sourceType: "epub",
        sourceId: "epub:book-a@u2:3",
        scope: "current_book",
      });
    });
  });
});
