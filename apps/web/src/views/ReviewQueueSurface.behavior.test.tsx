import { useState } from "react";
import { render, screen, within } from "@testing-library/react";
import { createI18nRuntime } from "@lumoralingo/i18n";
import { I18nProvider } from "@lumoralingo/i18n/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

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
        selectedAction="forgot"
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

  it("does not add a Next step for successful ratings and keeps saving labels intact", async () => {
    const props = createProps();
    const currentItem = {
      id: 1,
      source_id: "epub:book:0",
      sentence_text: "A compact sentence.",
      difficulty_type: "vocabulary",
      is_first_review: true,
    };
    const view = render(
      <ReviewQueueSurface
        {...props}
        currentItem={currentItem}
        selectedAction="remembered"
      />,
    );
    expect(
      screen.getByRole("heading", { name: "Sentence Review" }),
    ).toBeVisible();
    expect(screen.getByRole("button", { name: "Remembered" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Easy" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(
      screen.queryByRole("button", { name: "Next" }),
    ).not.toBeInTheDocument();
    view.rerender(
      <ReviewQueueSurface
        {...props}
        currentItem={currentItem}
        selectedAction="remembered"
        isSubmitting
      />,
    );
    for (const name of ["Forgot", "Remembered", "Easy"]) {
      expect(screen.getByRole("button", { name })).toBeDisabled();
      expect(screen.getByText(name)).toBeVisible();
    }
    view.rerender(
      <ReviewQueueSurface
        {...props}
        currentItem={currentItem}
        selectedAction="forgot"
      />,
    );
    expect(screen.getByRole("button", { name: "Remembered" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Easy" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next" })).toBeEnabled();
    view.rerender(
      <ReviewQueueSurface
        {...props}
        currentItem={currentItem}
        selectedAction="easy"
        advanceError
      />,
    );
    expect(
      screen.queryByRole("button", { name: "Next" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Easy" })).toBeDisabled();
    expect(screen.getByRole("alert")).toBeVisible();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(props.onNext).toHaveBeenCalledOnce();
    expect(props.onAction).not.toHaveBeenCalled();
  });

  it("shows source and remaining cards, and surrounds one current sentence with context", () => {
    const props = createProps();
    render(
      <ReviewQueueSurface
        {...props}
        currentIndex={2}
        queueLength={12}
        currentItem={{
          id: 1,
          source_id: "epub:book:0",
          source_title: "Book title",
          chapter_title: "Chapter 4",
          sentence_text: "A compact sentence.",
          difficulty_type: "vocabulary",
          is_first_review: true,
        }}
        showContext
        contextData={{
          previous_sentence: "Before the sentence.",
          target_sentence: "A compact sentence.",
          next_sentence: "After the sentence.",
        }}
      />,
    );
    expect(screen.getByText("Book title · Chapter 4")).toBeVisible();
    expect(screen.getByText("Card 3 / 12")).toBeVisible();
    expect(screen.getByText("Pending 10")).toBeVisible();
    expect(
      screen.getByRole("main").textContent?.match(/A compact sentence\./g),
    ).toHaveLength(1);
    for (const text of ["Before the sentence.", "After the sentence."]) {
      expect(screen.getByText(text).closest("[dir]")).toHaveAttribute(
        "dir",
        "ltr",
      );
    }
    expect(
      screen.getByRole("button", { name: "Show or hide sentence context" }),
    ).toHaveAttribute("aria-pressed", "true");
  });

  it("resets scrolling for navigation but not streamed explanation chunks", () => {
    const props = {
      ...createProps(),
      currentItem: {
        id: 1,
        source_id: "epub:book:0",
        sentence_text: "A compact sentence.",
        difficulty_type: "vocabulary",
        is_first_review: true,
      },
      showHelpPanel: true,
      isLoadingHelp: true,
    };
    const view = render(
      <ReviewQueueSurface
        {...props}
        helpStage={2}
        helpContent="Partial help"
      />,
    );
    const scroll = screen.getByTestId("sentence-review-help-scroll");
    scroll.scrollTop = 240;
    view.rerender(
      <ReviewQueueSurface
        {...props}
        helpStage={2}
        helpContent="Partial help with another chunk"
      />,
    );
    expect(scroll.scrollTop).toBe(240);
    view.rerender(
      <ReviewQueueSurface {...props} helpStage={3} helpContent="A new stage" />,
    );
    expect(scroll.scrollTop).toBe(0);
  });

  it("keeps loading and empty states named with a working exit and practice actions", async () => {
    const props = createProps();
    const view = render(<ReviewQueueSurface {...props} loading />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading Queue...");
    await userEvent.click(screen.getByRole("button", { name: "Back" }));
    expect(props.onBack).toHaveBeenCalledOnce();
    view.rerender(<ReviewQueueSurface {...props} queueLength={0} />);
    expect(
      screen.getByRole("heading", { name: "All Caught Up" }),
    ).toBeVisible();
    expect(
      screen.queryByTestId("sentence-review-progress"),
    ).not.toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Random Review" }),
    );
    await userEvent.click(
      screen.getByRole("button", { name: "Refresh queue" }),
    );
    expect(props.onStartRandomReview).toHaveBeenCalledOnce();
    expect(props.onRefreshQueue).toHaveBeenCalledOnce();
  });

  it.each(["en-US", "ar-SA"] as const)(
    "keeps a failed queue out of completion and recovers through its direct refresh action in %s",
    async (locale) => {
      const runtime = await createI18nRuntime({ locale });
      const user = userEvent.setup();
      const props = createProps();
      function RetryQueue() {
        const [queueLoadFailed, setQueueLoadFailed] = useState(true);
        return (
          <ReviewQueueSurface
            {...props}
            queueLength={0}
            queueLoadFailed={queueLoadFailed}
            onRefreshQueue={() => {
              props.onRefreshQueue();
              setQueueLoadFailed(false);
            }}
          />
        );
      }
      const view = render(
        <I18nProvider runtime={runtime}>
          <RetryQueue />
        </I18nProvider>,
      );
      expect(screen.getByRole("alert")).toBeVisible();
      expect(
        screen.getByRole("heading", {
          name: runtime.t("learning:reviewHub.unavailableTitle"),
        }),
      ).toBeVisible();
      expect(
        screen.getByText(runtime.t("learning:reviewHub.unavailableMessage")),
      ).toBeVisible();
      expect(
        screen.queryByText(runtime.t("learning:sentenceReview.emptyTitle")),
      ).not.toBeInTheDocument();
      expect(
        screen.queryByText(runtime.t("learning:sentenceReview.emptyMessage")),
      ).not.toBeInTheDocument();
      expect(view.container.querySelector(".lucide-check-circle")).toBeNull();
      expect(
        screen.queryByRole("button", {
          name: runtime.t("learning:sentenceReview.randomReview"),
        }),
      ).not.toBeInTheDocument();
      await user.click(
        screen.getByRole("button", {
          name: runtime.t("learning:sentenceReview.refreshQueue"),
        }),
      );
      expect(props.onRefreshQueue).toHaveBeenCalledOnce();
      expect(props.onStartRandomReview).not.toHaveBeenCalled();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(
        screen.getByRole("heading", {
          name: runtime.t("learning:sentenceReview.emptyTitle"),
        }),
      ).toBeVisible();
      expect(
        screen.getByText(runtime.t("learning:sentenceReview.emptyMessage")),
      ).toBeVisible();
      expect(
        view.container.querySelector(".lucide-check-circle"),
      ).not.toBeNull();
      expect(
        screen.getByRole("button", {
          name: runtime.t("learning:sentenceReview.randomReview"),
        }),
      ).toBeEnabled();
    },
  );

  it("retains loaded questions, scroll position and direct refresh after refresh failure", async () => {
    const user = userEvent.setup();
    const props = createProps();
    const currentItem = {
      id: 7,
      source_id: "epub:book:0",
      sentence_text: "The prepared question stays available.",
      difficulty_type: "vocabulary",
      is_first_review: false,
    };
    const view = render(
      <ReviewQueueSurface {...props} currentItem={currentItem} />,
    );
    const scroll = screen.getByTestId("sentence-review-scroll");
    scroll.scrollTop = 180;
    view.rerender(
      <ReviewQueueSurface
        {...props}
        currentItem={currentItem}
        queueLoadFailed
      />,
    );
    expect(screen.getByTestId("sentence-review-scroll")).toBe(scroll);
    expect(scroll.scrollTop).toBe(180);
    expect(scroll).toBeVisible();
    expect(scroll).toHaveTextContent(currentItem.sentence_text);
    expect(screen.getByText("Card 1 / 1")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(screen.queryByText("All Caught Up")).not.toBeInTheDocument();
    expect(screen.queryByText("Reviews unavailable")).not.toBeInTheDocument();
    await user.click(screen.getByTitle("Refresh queue"));
    expect(props.onRefreshQueue).toHaveBeenCalledOnce();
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
