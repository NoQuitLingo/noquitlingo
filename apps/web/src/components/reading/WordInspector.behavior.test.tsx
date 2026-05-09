import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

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
  it("marks the selected word through the visible footer action", async () => {
    const user = userEvent.setup();
    const onMarkAsKnown = vi.fn();

    render(<WordInspector {...baseProps} onMarkAsKnown={onMarkAsKnown} />);

    await user.click(screen.getByRole("button", { name: /mark known/i }));

    expect(onMarkAsKnown).toHaveBeenCalledWith("tenacious");
  });
});
