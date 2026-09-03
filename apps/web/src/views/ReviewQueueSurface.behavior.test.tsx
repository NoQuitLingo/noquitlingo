import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ReviewQueueSurface } from "./ReviewQueueSurface";

const createProps = () => ({
  currentIndex: 0,
  queueLength: 1,
  showTopNavSlot: false,
  onBack: vi.fn(),
  onPlayAudio: vi.fn(),
  onToggleContext: vi.fn(),
  onRefreshQueue: vi.fn(),
  onStartRandomReview: vi.fn(),
  onWordClick: vi.fn(),
  onForgot: vi.fn(),
  onAction: vi.fn(),
  onNext: vi.fn(),
  onHelpResponse: vi.fn(),
  onRetryHelp: vi.fn(),
  onSkipHelp: vi.fn(),
});

describe("ReviewQueueSurface lookup interactions", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      vi.fn().mockImplementation(() => ({
        disconnect: vi.fn(),
        observe: vi.fn(),
      })),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("routes each review control through its semantic handler", async () => {
    const user = userEvent.setup();
    const props = createProps();
    const currentItem = {
      id: 7,
      source_id: "epub:book:0",
      sentence_text: "A difficult sentence.",
      highlighted_items: ["difficult"],
      difficulty_type: "vocabulary",
      is_first_review: false,
    };
    const view = render(
      <ReviewQueueSurface {...props} currentItem={currentItem} />,
    );

    await user.click(screen.getByTitle("Play sentence audio"));
    expect(props.onPlayAudio).toHaveBeenCalledWith("A difficult sentence.");
    await user.click(screen.getByRole("button", { name: "Context" }));
    expect(props.onToggleContext).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Forgot" }));
    expect(props.onForgot).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Remembered" }));
    expect(props.onAction).toHaveBeenCalledWith("remembered");

    view.rerender(
      <ReviewQueueSurface
        {...props}
        currentItem={currentItem}
        selectedAction="remembered"
      />,
    );
    await user.click(screen.getByRole("button", { name: "Next" }));
    expect(props.onNext).toHaveBeenCalledTimes(1);
    expect(props.onNext.mock.calls[0]).toEqual([]);

    view.rerender(
      <ReviewQueueSurface
        {...props}
        currentItem={currentItem}
        showHelpPanel
        helpStage={2}
        helpContent="A simpler explanation."
      />,
    );
    await user.click(screen.getByRole("button", { name: "Got it" }));
    expect(props.onHelpResponse).toHaveBeenCalledWith(true);
    await user.click(screen.getByRole("button", { name: /still unclear/i }));
    expect(props.onHelpResponse).toHaveBeenCalledWith(false);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(props.onSkipHelp).toHaveBeenCalledTimes(1);
  });

  it("allows review targets and detected collocations without making ordinary words queryable", async () => {
    const user = userEvent.setup();
    const props = createProps();

    render(
      <ReviewQueueSurface
        {...props}
        currentItem={{
          id: 1,
          source_id: "epub:book:0",
          sentence_text: "Opaque plans take shape slowly.",
          highlighted_items: ["opaque"],
          difficulty_type: "vocabulary",
          is_first_review: false,
        }}
        collocations={[
          {
            text: "take shape",
            key_word: "shape",
            start_word_idx: 2,
            end_word_idx: 3,
            difficulty: 2,
          },
        ]}
      />,
    );

    await user.click(screen.getByText("plans"));
    expect(props.onWordClick).not.toHaveBeenCalled();

    await user.click(screen.getByText("Opaque"));
    expect(props.onWordClick).toHaveBeenLastCalledWith(
      "opaque",
      "Opaque plans take shape slowly.",
    );

    await user.click(screen.getByText("take shape"));
    expect(props.onWordClick).toHaveBeenLastCalledWith(
      "take shape",
      "Opaque plans take shape slowly.",
    );
  });

  it("keeps a stored phrase target highlighted and queryable without a detected collocation", async () => {
    const user = userEvent.setup();
    const props = createProps();

    render(
      <ReviewQueueSurface
        {...props}
        currentItem={{
          id: 2,
          source_id: "epub:book:0",
          sentence_text: "This became a big deal today.",
          highlighted_items: ["big deal"],
          difficulty_type: "vocabulary",
          is_first_review: true,
        }}
        collocations={[]}
      />,
    );

    await user.click(screen.getByText("big deal"));
    expect(props.onWordClick).toHaveBeenCalledWith(
      "big deal",
      "This became a big deal today.",
    );
  });
});
