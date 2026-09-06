import { render, screen, within } from "@testing-library/react";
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

    expect(
      within(screen.getByRole("banner")).getByTestId(
        "sentence-review-progress",
      ),
    ).toBeVisible();
    expect(
      within(screen.getByRole("main")).queryByTestId(
        "sentence-review-progress",
      ),
    ).not.toBeInTheDocument();
    await user.click(screen.getByTitle("Play sentence audio"));
    expect(props.onPlayAudio).toHaveBeenCalledWith("A difficult sentence.");
    for (const title of [
      "Play sentence audio",
      "Show or hide sentence context",
      "Refresh queue",
    ]) {
      expect(screen.getByTitle(title)).toHaveClass(
        "border-0",
        "bg-transparent",
        "h-11",
        "w-11",
      );
      expect(screen.getByTitle(title).textContent).toBe("");
    }
    await user.click(screen.getByTitle("Show or hide sentence context"));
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
    await user.click(screen.getByRole("button", { name: /I understand now/i }));
    expect(props.onHelpResponse).toHaveBeenCalledWith(true);
    await user.click(screen.getByRole("button", { name: /still unclear/i }));
    expect(props.onHelpResponse).toHaveBeenCalledWith(false);
    await user.click(screen.getByRole("button", { name: /skip for now/i }));
    expect(props.onSkipHelp).toHaveBeenCalledTimes(1);
  });

  it.each([1, 2, 3, 4])(
    "keeps stage %s neutral, streamed content visible, and actions usable",
    async (stage) => {
      const user = userEvent.setup();
      const props = createProps();
      const currentItem = {
        id: 7,
        source_id: "epub:book:0",
        source_title: "Book title",
        chapter_title: "Chapter 4",
        sentence_text: "An opaque idea.",
        highlighted_items: ["opaque"],
        difficulty_type: "vocabulary",
        is_first_review: false,
      };
      const view = render(
        <ReviewQueueSurface
          {...props}
          currentItem={currentItem}
          showHelpPanel
          helpStage={stage}
          helpContent="**Streamed help** remains visible."
          isLoadingHelp
        />,
      );
      expect(
        within(screen.getByRole("banner")).getByTestId(
          "sentence-review-progress",
        ),
      ).toBeVisible();
      expect(screen.getAllByTestId("sentence-review-progress")).toHaveLength(1);
      const progress = screen.getByRole("progressbar");
      expect(progress).toHaveAttribute("aria-valuenow", String(stage));
      expect(progress).toHaveAttribute("aria-valuemax", "4");
      expect(screen.getByRole("heading", { name: "AI analysis" })).toHaveClass(
        "text-xs",
        "font-normal",
        "text-text-muted",
      );
      expect(screen.getByText("Streamed help")).toBeVisible();
      expect(screen.getByText("Book title · Chapter 4")).toBeVisible();
      expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
      await user.click(screen.getByText("opaque"));
      expect(props.onWordClick).toHaveBeenCalledWith(
        "opaque",
        "An opaque idea.",
      );
      for (const title of [
        "Play sentence audio",
        "Show or hide sentence context",
        "Refresh queue",
      ]) {
        expect(screen.getByTitle(title)).toHaveClass(
          "border-0",
          "bg-transparent",
          "h-11",
          "w-11",
        );
        expect(screen.getByTitle(title).textContent).toBe("");
      }
      await user.click(screen.getByTitle("Play sentence audio"));
      expect(props.onPlayAudio).toHaveBeenCalledWith("An opaque idea.");
      await user.click(screen.getByRole("button", { name: /still unclear/i }));
      expect(props.onHelpResponse).toHaveBeenCalledWith(false);
      // The last stage still advances through the shared hook; it is not a dead end.
      if (stage === 4) expect(screen.getByText("Next")).toBeVisible();
      expect(screen.queryByText("Max Level")).not.toBeInTheDocument();

      view.rerender(
        <ReviewQueueSurface
          {...props}
          currentItem={currentItem}
          showHelpPanel
          helpStage={stage}
          helpContent="Ready help"
        />,
      );
      await user.click(screen.getByRole("button", { name: "Try again" }));
      expect(props.onRetryHelp).toHaveBeenCalledTimes(1);
      view.rerender(
        <ReviewQueueSurface
          {...props}
          currentItem={currentItem}
          showHelpPanel
          helpStage={stage}
          isSubmitting
        />,
      );
      for (const name of [
        /still unclear/i,
        /I understand now/i,
        /skip for now/i,
        /Try again/,
      ]) {
        expect(screen.getByRole("button", { name })).toBeDisabled();
      }
    },
  );

  it("isolates English stages from the support-language direction", () => {
    const props = createProps();
    const item = {
      id: 7,
      source_id: "epub:book:0",
      sentence_text: "An idea.",
      difficulty_type: "vocabulary",
      is_first_review: false,
    };
    const view = render(
      <ReviewQueueSurface
        {...props}
        currentItem={item}
        showHelpPanel
        helpStage={3}
        explanationDirection="rtl"
        helpContent="Simple English"
      />,
    );
    expect(screen.getByText("Simple English").closest("[dir]")).toHaveAttribute(
      "dir",
      "ltr",
    );
    view.rerender(
      <ReviewQueueSurface
        {...props}
        currentItem={item}
        showHelpPanel
        helpStage={4}
        explanationDirection="rtl"
        helpContent="شرح الجملة"
      />,
    );
    expect(screen.getByText("شرح الجملة").closest("[dir]")).toHaveAttribute(
      "dir",
      "rtl",
    );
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
