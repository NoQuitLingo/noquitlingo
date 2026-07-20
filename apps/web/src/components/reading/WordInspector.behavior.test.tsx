import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { getWordContexts, getWordUsages } from "../../api/client";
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

const dictionarySourceIds = [
  "free_ecdict",
  "free_wiktextract_en",
  "local_ldoce",
  "local_collins",
];

const makeDictionarySources = () =>
  dictionarySourceIds.map((sourceId) => ({
    sourceId,
    displayName: sourceId,
    found: true,
    entries: [{ headword: "history", senses: [{ definition: "the past" }] }],
  }));

describe("WordInspector behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("shows the shared unavailable message when the dictionary is not configured", () => {
    render(
      <WordInspector
        {...baseProps}
        inspectorData={{
          found: false,
          sources: [],
          dictionaryState: "unconfigured",
        }}
      />,
    );

    expect(screen.getByText("暂无可用词典")).toBeInTheDocument();
    expect(screen.queryByText("Word not found")).not.toBeInTheDocument();
  });

  it("keeps lookup history accessible when the dictionary is not configured", async () => {
    const user = userEvent.setup();
    vi.mocked(getWordContexts).mockResolvedValueOnce([
      {
        word: "tenacious",
        source_type: "epub",
        source_id: "epub:book-a@u2:3",
        source_title: "A Test Book",
        created_at: "2026-07-14T12:00:00Z",
        context_sentence: "She remained tenacious during practice.",
      },
    ]);

    render(
      <WordInspector
        {...baseProps}
        inspectorData={{
          found: false,
          sources: [],
          dictionaryState: "unconfigured",
        }}
      />,
    );

    await user.click(
      await screen.findByRole("button", { name: /history \(1\)/i }),
    );

    expect(screen.getByText("Lookup History")).toBeInTheDocument();
    expect(screen.getByText("A Test Book")).toBeInTheDocument();
    expect(screen.queryByText("Word not found")).not.toBeInTheDocument();
  });

  it("marks the selected word through the visible footer action", async () => {
    const user = userEvent.setup();
    const onMarkAsKnown = vi.fn();

    render(<WordInspector {...baseProps} onMarkAsKnown={onMarkAsKnown} />);

    await user.click(screen.getByRole("button", { name: /mark known/i }));

    expect(onMarkAsKnown).toHaveBeenCalledWith("tenacious");
  });

  it("closes the lookup dialog with Escape", () => {
    const onClose = vi.fn();

    render(<WordInspector {...baseProps} onClose={onClose} />);

    fireEvent.keyDown(screen.getByRole("dialog", { name: /lookup tenacious/i }), {
      key: "Escape",
    });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("loads usages only after opening the usages tab with current-book scope", async () => {
    const user = userEvent.setup();

    render(
      <WordInspector
        {...baseProps}
        inspectorData={{
          found: true,
          sources: [
            {
              sourceId: "free_ecdict",
              displayName: "Free ECDICT",
              found: true,
              entries: [{ headword: "tenacious" }],
            },
          ],
        }}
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

  it("keeps usage and history tabs visible when many dictionary sources are active", () => {
    const { container } = render(
      <WordInspector
        {...baseProps}
        inspectorData={{ found: true, sources: makeDictionarySources() }}
      />,
    );

    const dictionaryTabScroller = container.querySelector(
      ".reading-dictionary-tab-scrollbar",
    );
    expect(dictionaryTabScroller).not.toBeNull();
    expect(dictionaryTabScroller).toHaveClass("overflow-x-auto");
    expect(screen.getByRole("button", { name: /free_ecdict/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /local_collins/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /usages/i })).toBeTruthy();
    expect(screen.getByRole("button", { name: /history/i })).toBeTruthy();
  });

  it("splits the tab bar between usages and history when every dictionary misses", async () => {
    vi.mocked(getWordContexts).mockResolvedValueOnce([
      {
        word: "dysmorphia",
        source_type: "epub",
        source_id: "epub:book-a@u2:3",
        source_title: "A Test Book",
        created_at: "2026-07-14T12:00:00Z",
        context_sentence: "The article discusses dysmorphia.",
      },
    ]);

    const { container } = render(
      <WordInspector
        {...baseProps}
        selectedWord="dysmorphia"
        inspectorData={{
          found: false,
          sources: dictionarySourceIds.map((sourceId) => ({
            sourceId,
            displayName: sourceId,
            found: false,
            entries: [],
          })),
        }}
      />,
    );

    const historyTab = await screen.findByRole("button", {
      name: /history \(1\)/i,
    });
    const usagesTab = screen.getByRole("button", { name: /usages \(0\)/i });

    expect(
      container.querySelector(".reading-dictionary-tab-scrollbar"),
    ).toBeNull();
    expect(historyTab.parentElement).toHaveClass("flex-1");
    expect(historyTab).toHaveClass("flex-1");
    expect(usagesTab).toHaveClass("flex-1");
  });

  it("renders Wiktextract source display labels from dictionary metadata", () => {
    render(
      <WordInspector
        {...baseProps}
        inspectorData={{
          found: true,
          sources: [
            {
              sourceId: "free_wiktextract_en",
              displayName: "Wiktextract",
              found: true,
              entries: [{ headword: "history", senses: [{ definition: "the past" }] }],
            },
          ],
        }}
      />,
    );

    expect(screen.getByRole("button", { name: /^Wiktextract$/i })).toBeTruthy();
  });

  it("rotates dictionary tabs from the selected source for quick next-source clicks", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <WordInspector
        {...baseProps}
        inspectorData={{ found: true, sources: makeDictionarySources() }}
      />,
    );
    const dictionaryTabScroller = container.querySelector(
      ".reading-dictionary-tab-scrollbar",
    );
    const tabLabels = () =>
      Array.from(dictionaryTabScroller?.querySelectorAll("button") || []).map(
        (button) => button.textContent?.trim(),
      );

    expect(tabLabels()).toEqual(dictionarySourceIds);

    await user.click(
      screen.getByRole("button", { name: /free_wiktextract_en/i }),
    );

    expect(tabLabels()).toEqual([
      "free_wiktextract_en",
      "local_ldoce",
      "local_collins",
      "free_ecdict",
    ]);

    await user.click(screen.getByRole("button", { name: /local_ldoce/i }));

    expect(tabLabels()).toEqual([
      "local_ldoce",
      "local_collins",
      "free_ecdict",
      "free_wiktextract_en",
    ]);
  });

});
