import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import {
  HotkeyHelpModal,
  QuickJumpOverlay,
  StudyBasketPanel,
} from "./PlayerPanels";

const baseProps = {
  showStudySidebarDesktop: true,
  showStudySidebarMobile: false,
  setShowStudySidebarDesktop: () => {},
  closeStudySidebarMobile: () => {},
  lastJumpPosition: null,
  returnToLastJumpPosition: () => {},
  lookupItems: [],
  removeLookupItem: () => {},
  bookmarkedSentences: [],
  removeBookmarkedSentence: () => {},
  sortedUnclearMarks: [],
  focusTranscriptRevealOnDemand: false,
  revealedUnclearKeys: new Set<string>(),
  playUnclearMark: () => {},
  incrementUnclearMarkJump: () => {},
  removeUnclearMark: () => {},
  toggleRevealUnclearSentence: () => {},
  jumpToSentence: () => {},
  defaultUnclearMarkRewindSeconds: 2,
  openStudySidebarMobile: () => {},
  selectedStudyBasketItemKey: null,
  selectStudyBasketItem: () => {},
};

describe("StudyBasketPanel", () => {
  it("skips unchanged lookup work on clock ticks but renders replacement content", () => {
    const readText = vi.fn(() => "saved lookup");
    const lookupItems = [
      {
        key: "lookup-1",
        kind: "word" as const,
        learningLanguage: "en" as const,
        canonicalText: "saved lookup",
        get text() {
          return readText();
        },
        sentence: "A saved lookup context.",
        sentenceIndex: 1,
        sourceId: "podcast:1:1",
        count: 1,
      },
    ];
    const view = render(
      <StudyBasketPanel
        {...baseProps}
        lookupItems={lookupItems}
        currentTime={12}
        activeSegmentIndex={1}
      />,
    );
    expect(readText).toHaveBeenCalled();
    readText.mockClear();
    view.rerender(
      <StudyBasketPanel
        {...baseProps}
        lookupItems={lookupItems}
        currentTime={13}
        activeSegmentIndex={2}
      />,
    );
    expect(readText).not.toHaveBeenCalled();
    view.rerender(
      <StudyBasketPanel
        {...baseProps}
        lookupItems={[{ ...lookupItems[0], text: "replacement lookup" }]}
        currentTime={13}
      />,
    );
    expect(screen.getByText("replacement lookup")).toBeVisible();
    expect(screen.queryByText("saved lookup")).toBeNull();
  });

  it("collapses and expands each study basket section from its heading", async () => {
    const user = userEvent.setup();
    render(
      <StudyBasketPanel
        {...baseProps}
        lookupItems={[
          {
            key: "lookup-1",
            kind: "word",
            learningLanguage: "en" as const,
            canonicalText: "lookup item",
            text: "lookup item",
            sentence: "Unique lookup context.",
            sentenceIndex: 1,
            sourceId: "podcast:1:1",
            count: 1,
          },
        ]}
        bookmarkedSentences={[
          {
            key: "sentence-1",
            sentence: "Unique saved sentence.",
            sentenceIndex: 2,
            sourceId: "podcast:1:2",
          },
        ]}
        sortedUnclearMarks={[
          {
            key: "unclear-1",
            sentence: "Unique unclear sentence.",
            sentenceIndex: 3,
            sourceId: "podcast:1:3",
            startTime: 3,
            endTime: 4,
            markCount: 1,
            jumpCount: 0,
            lastMarkedAt: new Date(0).toISOString(),
            autoReplayCountUsed: 1,
          },
        ]}
      />,
    );

    const sections = [
      { name: "Lookups (1)", content: "lookup item" },
      { name: "Saved Sentences (1)", content: "Unique saved sentence." },
      { name: "Unclear Marks (1)", content: "Unique unclear sentence." },
    ];

    for (const section of sections) {
      const toggle = screen.getByRole("button", { name: section.name });
      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(toggle).toHaveClass("lg:sticky");
      expect(screen.getByText(section.content)).toBeInTheDocument();

      await user.click(toggle);

      expect(toggle).toHaveAttribute("aria-expanded", "false");
      expect(screen.queryByText(section.content)).not.toBeInTheDocument();

      await user.click(toggle);

      expect(toggle).toHaveAttribute("aria-expanded", "true");
      expect(screen.getByText(section.content)).toBeInTheDocument();
    }
  });

  it("keeps every section heading flush with the desktop scrollport", () => {
    const { container } = render(<StudyBasketPanel {...baseProps} />);

    const scrollRoot = container.querySelector(
      '[data-study-basket-scroll="desktop"]',
    );
    expect(scrollRoot).toHaveClass("pt-0");
    expect(
      screen.queryByText(
        "Collect lookup history, saved lines, and unclear marks while you study.",
      ),
    ).not.toBeInTheDocument();

    const sectionNames = [
      "Lookups (0)",
      "Saved Sentences (0)",
      "Unclear Marks (0)",
    ];

    for (const name of sectionNames) {
      const heading = screen.getByRole("button", { name });
      expect(heading).toHaveClass(
        "w-full",
        "lg:sticky",
        "lg:top-0",
        "lg:z-10",
        "lg:bg-surface-card",
      );
      expect(heading.parentElement).toHaveClass("lg:-mx-3");
      expect(heading).not.toHaveClass("sticky");
    }

    for (const name of sectionNames.slice(1)) {
      expect(screen.getByRole("button", { name }).parentElement).toHaveClass(
        "lg:!mt-0",
      );
    }
  });

  it("keeps the narrow basket sections without a repeated count summary", () => {
    render(
      <StudyBasketPanel
        {...baseProps}
        showStudySidebarDesktop={false}
        showStudySidebarMobile
      />,
    );
    expect(
      screen.queryByText("Lookups: 0 | Sentences: 0 | Unclear: 0"),
    ).toBeNull();
    expect(
      screen.queryByText(
        "Collect lookup history, saved lines, and unclear marks while you study.",
      ),
    ).toBeNull();
    for (const name of [
      "Lookups (0)",
      "Saved Sentences (0)",
      "Unclear Marks (0)",
    ]) {
      expect(screen.getByRole("button", { name })).toBeVisible();
    }
  });

  it("reveals a collapsed section when keyboard navigation selects its item", async () => {
    const user = userEvent.setup();
    const lookupItems = [
      {
        key: "lookup-1",
        kind: "word" as const,
        learningLanguage: "en" as const,
        canonicalText: "keyboard lookup",
        text: "keyboard lookup",
        sentence: "Keyboard-selected lookup context.",
        sentenceIndex: 1,
        sourceId: "podcast:1:1",
        count: 1,
      },
    ];
    const { rerender } = render(
      <StudyBasketPanel {...baseProps} lookupItems={lookupItems} />,
    );

    const toggle = screen.getByRole("button", { name: "Lookups (1)" });
    await user.click(toggle);
    expect(screen.queryByText("keyboard lookup")).not.toBeInTheDocument();

    rerender(
      <StudyBasketPanel
        {...baseProps}
        lookupItems={lookupItems}
        selectedStudyBasketItemKey="lookup:lookup-1"
      />,
    );

    expect(await screen.findByText("keyboard lookup")).toBeInTheDocument();
    expect(toggle).toHaveAttribute("aria-expanded", "true");
  });

  it("keeps the keyboard target selected while opening the desktop drawer", () => {
    const originalRequestAnimationFrame = window.requestAnimationFrame;
    const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
    const selectStudyBasketItem = vi.fn();
    const scrollIntoView = vi.fn();
    const lookupItems = [
      {
        key: "lookup-keyboard",
        kind: "word" as const,
        learningLanguage: "en" as const,
        canonicalText: "keyboard target",
        text: "keyboard target",
        sentence: "The keyboard selected this item.",
        sentenceIndex: 2,
        sourceId: "podcast:1:2",
        count: 1,
      },
    ];
    const bookmarkedSentences = [
      {
        key: "sentence-playback",
        sentence: "This item is nearer to playback.",
        sentenceIndex: 20,
        sourceId: "podcast:1:20",
      },
    ];

    window.requestAnimationFrame = ((callback: FrameRequestCallback) => {
      callback(0);
      return 0;
    }) as typeof window.requestAnimationFrame;
    HTMLElement.prototype.scrollIntoView = scrollIntoView;

    try {
      const { rerender } = render(
        <StudyBasketPanel
          {...baseProps}
          showStudySidebarDesktop={false}
          lookupItems={lookupItems}
          bookmarkedSentences={bookmarkedSentences}
          activeSegmentIndex={20}
          currentTime={20}
          selectStudyBasketItem={selectStudyBasketItem}
        />,
      );

      rerender(
        <StudyBasketPanel
          {...baseProps}
          showStudySidebarDesktop
          selectedStudyBasketItemKey="lookup:lookup-keyboard"
          lookupItems={lookupItems}
          bookmarkedSentences={bookmarkedSentences}
          activeSegmentIndex={20}
          currentTime={20}
          selectStudyBasketItem={selectStudyBasketItem}
        />,
      );

      const selectedCard = screen
        .getByText("keyboard target")
        .closest("[data-study-basket-item-key]");
      expect(selectedCard).toHaveAttribute(
        "data-selected-study-basket-item",
        "true",
      );
      expect(selectStudyBasketItem).toHaveBeenCalledWith(
        "lookup:lookup-keyboard",
      );
      expect(selectStudyBasketItem).not.toHaveBeenCalledWith(
        "sentence:sentence-playback",
      );
      expect(scrollIntoView).toHaveBeenCalledWith({
        block: "center",
        behavior: "smooth",
      });
    } finally {
      window.requestAnimationFrame = originalRequestAnimationFrame;
      HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
    }
  });

  it("keeps a two-digit jump count together in the desktop sidebar", () => {
    render(
      <StudyBasketPanel
        {...baseProps}
        sortedUnclearMarks={[
          {
            key: "unclear-1",
            sentence: "This transcript line is difficult.",
            sentenceIndex: 12,
            sourceId: "podcast:1:12",
            startTime: 15,
            endTime: 18,
            markCount: 2,
            jumpCount: 12,
            lastMarkedAt: new Date(0).toISOString(),
            autoReplayCountUsed: 2,
          },
        ]}
      />,
    );

    expect(screen.getByText("jump ×12")).toHaveClass("whitespace-nowrap");
  });

  it("documents both Study Basket navigation keymaps and their context", () => {
    const { rerender } = render(
      <HotkeyHelpModal
        showHotkeyHelp
        setShowHotkeyHelp={() => {}}
        keymapMode="vim"
      />,
    );

    expect(
      screen.getByText("Previous/next Study Log item (player)"),
    ).toBeInTheDocument();
    expect(screen.getByText("Shift+K / Shift+J")).toBeInTheDocument();
    expect(screen.getByText("Bookmark current sentence")).toBeInTheDocument();
    expect(screen.getByText("B")).toBeInTheDocument();
    expect(screen.getByText("Loop current sentence")).toBeInTheDocument();
    expect(screen.getByText("L")).toBeInTheDocument();
    expect(screen.getByText("Playback speed")).toBeInTheDocument();
    expect(screen.getByText("- / +")).toBeInTheDocument();
    expect(
      screen.getByText("Lookup selected text (Quick Jump)"),
    ).toBeInTheDocument();

    rerender(
      <HotkeyHelpModal
        showHotkeyHelp
        setShowHotkeyHelp={() => {}}
        keymapMode="standard"
      />,
    );
    expect(
      screen.getByText("Shift+ArrowUp / Shift+ArrowDown"),
    ).toBeInTheDocument();
  });
});

describe("QuickJumpOverlay", () => {
  it("renders each badge at its measured word center", () => {
    const { container } = render(
      <QuickJumpOverlay
        quickJumpActive
        quickJumpInput=""
        selectedWord={null}
        quickJumpBadges={[
          {
            id: "target",
            label: "a",
            centerX: 100,
            y: 80,
            width: 18,
            isSelected: true,
            isCollocation: false,
          },
        ]}
      />,
    );

    const badge = container.querySelector('[data-quick-jump-badge="target"]');
    expect(badge).toHaveStyle({ left: "100px", top: "80px", width: "18px" });
    expect(container.querySelector("[data-quick-jump-legend]")).toBeNull();
  });
});
