import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { FlatList, StyleSheet, Text } from "react-native";
import { useState } from "react";

import { nativeWindFallbacksByTheme } from "../../styles/nativeWindFallbacks";
import { colorTokensByTheme, rgbaToken } from "../../styles/tokens";
import {
  StudyBasketDrawerContent,
  type StudyBasketDrawerState,
  StudyBasketPanel,
} from "./UnifiedPlayerPanels";

jest.mock("lucide-react-native", () => ({
  Bookmark: () => null,
  ChevronDown: () => null,
  ChevronRight: () => null,
  Flag: () => null,
  Plus: () => null,
  Repeat: () => null,
  Trash2: () => null,
}));

function StatefulBasketHeader() {
  const [expanded, setExpanded] = useState(false);
  return (
    <Text
      accessibilityRole="button"
      accessibilityLabel="Toggle clip details"
      onPress={() => setExpanded(!expanded)}
    >
      {expanded ? "Expanded clip details" : "Collapsed clip details"}
    </Text>
  );
}

describe("StudyBasketDrawerContent", () => {
  it("bounds category mounts while retaining all rows and reaching the last saved sentence", async () => {
    jest.useFakeTimers();
    const scrollToOffset = jest
      .spyOn(FlatList.prototype, "scrollToOffset")
      .mockImplementation(() => undefined);
    try {
      const onFocusBookmark = jest.fn();
      const props = {
        lookupItems: Array.from({ length: 40 }, (_, index) => ({
          key: `word-${index}`,
          kind: "word" as const,
          text: `Lookup ${index}`,
          sentence: "A lookup context.",
          sentenceIndex: index,
          sourceId: "podcast:1:1",
          count: 1,
        })),
        bookmarkedSentences: Array.from({ length: 40 }, (_, index) => ({
          id: `saved-${index}`,
          text: `Saved sentence ${index}.`,
          startTime: index,
          endTime: index + 1,
          segmentIndex: index,
        })),
        unclearMarks: Array.from({ length: 40 }, (_, index) => ({
          id: `mark-${index}`,
          text: `Unclear sentence ${index}.`,
          markTime: index,
        })),
        onFocusLookup: jest.fn(),
        onRemoveLookup: jest.fn(),
        onFocusBookmark,
        onRemoveBookmark: jest.fn(),
        onPlayUnclearMark: jest.fn(),
        onRemoveUnclearMark: jest.fn(),
      };
      render(<StudyBasketDrawerContent {...props} />);
      for (const [category, prefix] of [
        ["Lookups", "lookup"],
        ["Unclear Marks", "unclear"],
        ["Saved Sentences", "saved"],
      ]) {
        fireEvent.press(screen.getByRole("tab", { name: `${category} (40)` }));
        const rows = screen.getAllByTestId(
          new RegExp(`^study-basket-${prefix}-(?!play-)`),
        );
        expect(rows.length).toBeGreaterThan(0);
        expect(rows.length).toBeLessThan(20);
        expect(screen.UNSAFE_getByType(FlatList).props.data).toHaveLength(40);
      }

      const list = screen.getByTestId("study-basket-list");
      const nativeContentOffset = list.props.contentOffset;
      fireEvent(list, "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 300 } },
      });
      screen.getAllByTestId(/^study-basket-saved-/).forEach((row, index) => {
        fireEvent(row, "layout", {
          nativeEvent: {
            layout: { x: 0, y: index * 100, width: 390, height: 100 },
          },
        });
      });
      fireEvent(list, "contentSizeChange", 390, 4000);
      fireEvent.scroll(list, {
        nativeEvent: {
          contentOffset: { x: 0, y: 3800 },
          contentSize: { width: 390, height: 4000 },
          layoutMeasurement: { width: 390, height: 300 },
        },
      });
      await act(async () => {
        jest.advanceTimersByTime(500);
      });
      fireEvent.press(
        screen.getByLabelText("Open saved sentence Saved sentence 39."),
      );
      expect(onFocusBookmark).toHaveBeenCalledWith(
        props.bookmarkedSentences[39],
      );
      expect(list.props.contentOffset).toBe(nativeContentOffset);
      scrollToOffset.mockClear();

      fireEvent.press(screen.getByRole("tab", { name: "Unclear Marks (40)" }));
      expect(scrollToOffset).toHaveBeenLastCalledWith({
        offset: 0,
        animated: false,
      });
      expect(
        screen.getByTestId("study-basket-list").props.contentOffset.y,
      ).toBe(0);
      fireEvent.scroll(screen.getByTestId("study-basket-list"), {
        nativeEvent: {
          contentOffset: { x: 0, y: 600 },
          contentSize: { width: 390, height: 4000 },
          layoutMeasurement: { width: 390, height: 300 },
        },
      });
      fireEvent.press(
        screen.getByRole("tab", { name: "Saved Sentences (40)" }),
      );
      expect(
        screen.getByTestId("study-basket-list").props.contentOffset.y,
      ).toBe(3800);
      expect(scrollToOffset).toHaveBeenLastCalledWith({
        offset: 3800,
        animated: false,
      });
      fireEvent.press(screen.getByRole("tab", { name: "Unclear Marks (40)" }));
      expect(
        screen.getByTestId("study-basket-list").props.contentOffset.y,
      ).toBe(600);
      expect(scrollToOffset).toHaveBeenLastCalledWith({
        offset: 600,
        animated: false,
      });
    } finally {
      scrollToOffset.mockRestore();
      jest.useRealTimers();
    }
  });

  it("restores after native layout grows without retaining an early clamped offset", () => {
    const scrollToOffset = jest
      .spyOn(FlatList.prototype, "scrollToOffset")
      .mockImplementation(() => undefined);
    const retainedState: StudyBasketDrawerState = {
      selectedSection: "unclear",
      scrollOffsets: { unclear: 1200 },
    };
    try {
      render(
        <StudyBasketDrawerContent
          retainedState={retainedState}
          lookupItems={[]}
          bookmarkedSentences={[]}
          unclearMarks={Array.from({ length: 20 }, (_, index) => ({
            id: `mark-${index}`,
            text: `Unclear sentence ${index}.`,
            markTime: index,
          }))}
          onFocusLookup={jest.fn()}
          onRemoveLookup={jest.fn()}
          onFocusBookmark={jest.fn()}
          onRemoveBookmark={jest.fn()}
          onPlayUnclearMark={jest.fn()}
          onRemoveUnclearMark={jest.fn()}
        />,
      );
      const list = screen.getByTestId("study-basket-list");
      fireEvent(list, "layout", {
        nativeEvent: { layout: { x: 0, y: 0, width: 390, height: 400 } },
      });
      fireEvent(list, "contentSizeChange", 390, 600);
      fireEvent.scroll(list, {
        nativeEvent: {
          contentOffset: { x: 0, y: 200 },
          contentSize: { width: 390, height: 600 },
          layoutMeasurement: { width: 390, height: 400 },
        },
      });
      expect(retainedState.scrollOffsets?.unclear).toBe(1200);
      expect(scrollToOffset).toHaveBeenLastCalledWith({
        offset: 200,
        animated: false,
      });

      fireEvent(list, "contentSizeChange", 390, 2400);
      expect(scrollToOffset).toHaveBeenLastCalledWith({
        offset: 1200,
        animated: false,
      });
      fireEvent.scroll(list, {
        nativeEvent: {
          contentOffset: { x: 0, y: 1200 },
          contentSize: { width: 390, height: 2400 },
          layoutMeasurement: { width: 390, height: 400 },
        },
      });
      fireEvent(list, "scrollBeginDrag", {
        nativeEvent: { contentOffset: { x: 0, y: 1200 } },
      });
      fireEvent.scroll(list, {
        nativeEvent: {
          contentOffset: { x: 0, y: 1470 },
          contentSize: { width: 390, height: 2400 },
          layoutMeasurement: { width: 390, height: 400 },
        },
      });
      scrollToOffset.mockClear();
      fireEvent(list, "contentSizeChange", 390, 2600);
      expect(retainedState.scrollOffsets?.unclear).toBe(1470);
      expect(scrollToOffset).not.toHaveBeenCalled();
    } finally {
      scrollToOffset.mockRestore();
    }
  });

  it("shows one category at a time while preserving header state and selected tab semantics", () => {
    render(
      <StudyBasketDrawerContent
        header={<StatefulBasketHeader />}
        lookupItems={[
          {
            key: "lookup-1",
            kind: "word",
            text: "mobile lookup",
            sentence: "Unique mobile lookup context.",
            sentenceIndex: 1,
            sourceId: "podcast:1:1",
            count: 1,
          },
        ]}
        bookmarkedSentences={[
          {
            id: "sentence-1",
            text: "Unique mobile saved sentence.",
            startTime: 2,
            endTime: 3,
            segmentIndex: 2,
          },
        ]}
        unclearMarks={[
          {
            id: "unclear-1",
            text: "Unique mobile unclear sentence.",
            markTime: 4,
          },
        ]}
        onFocusLookup={jest.fn()}
        onRemoveLookup={jest.fn()}
        onFocusBookmark={jest.fn()}
        onRemoveBookmark={jest.fn()}
        onPlayUnclearMark={jest.fn()}
        onRemoveUnclearMark={jest.fn()}
      />,
    );

    fireEvent.press(
      screen.getByRole("button", { name: "Toggle clip details" }),
    );
    const sections = [
      { name: "Lookups (1)", content: "mobile lookup" },
      { name: "Saved Sentences (1)", content: "Unique mobile saved sentence." },
      { name: "Unclear Marks (1)", content: "Unique mobile unclear sentence." },
    ];

    for (const section of sections) {
      fireEvent.press(screen.getByRole("tab", { name: section.name }));
      expect(
        screen.getByRole("tab", { name: section.name, selected: true }),
      ).toBeTruthy();
      expect(screen.getByText(section.content)).toBeVisible();
      expect(screen.getByText("Expanded clip details")).toBeVisible();
      for (const other of sections.filter((item) => item !== section)) {
        expect(screen.queryByText(other.content)).toBeNull();
      }
    }
  });

  it("uses Web-style card actions without redundant Focus buttons", () => {
    const onFocusLookup = jest.fn();
    const onRemoveLookup = jest.fn();
    const onFocusBookmark = jest.fn();
    const onRemoveBookmark = jest.fn();

    render(
      <StudyBasketDrawerContent
        lookupItems={[
          {
            key: "lookup-1",
            kind: "word",
            text: "mobile lookup",
            sentence: "Unique mobile lookup context.",
            sentenceIndex: 1,
            sourceId: "podcast:1:1",
            count: 2,
          },
        ]}
        bookmarkedSentences={[
          {
            id: "sentence-1",
            text: "Unique mobile saved sentence.",
            startTime: 2,
            endTime: 3,
            segmentIndex: 2,
          },
        ]}
        unclearMarks={[]}
        onFocusLookup={onFocusLookup}
        onRemoveLookup={onRemoveLookup}
        onFocusBookmark={onFocusBookmark}
        onRemoveBookmark={onRemoveBookmark}
        onPlayUnclearMark={jest.fn()}
        onRemoveUnclearMark={jest.fn()}
      />,
    );

    expect(screen.queryByText("Focus")).toBeNull();

    fireEvent.press(screen.getByLabelText("Open lookup mobile lookup"));
    expect(onFocusLookup).toHaveBeenCalledTimes(1);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("study-basket-lookup-lookup-1").props.style,
      ),
    ).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.action.primaryBgRgb,
        0.1,
      ),
      borderColor: rgbaToken(colorTokensByTheme.light.action.primaryBgRgb, 0.6),
    });

    fireEvent.press(screen.getByLabelText("Remove lookup mobile lookup"));
    fireEvent.press(screen.getByRole("tab", { name: "Saved Sentences (1)" }));
    fireEvent.press(
      screen.getByLabelText(
        "Open saved sentence Unique mobile saved sentence.",
      ),
    );
    expect(onFocusBookmark).toHaveBeenCalledTimes(1);

    fireEvent.press(
      screen.getByLabelText(
        "Remove saved sentence Unique mobile saved sentence.",
      ),
    );
    expect(onRemoveLookup).toHaveBeenCalledWith("lookup-1");
    expect(onRemoveBookmark).toHaveBeenCalledWith("sentence-1");
  });

  it("keeps meaningful mark counts secondary and preserves on-demand transcript reveal", () => {
    const onPlayUnclearMark = jest.fn();

    render(
      <StudyBasketDrawerContent
        transcriptVisibility="mask"
        lookupItems={[]}
        bookmarkedSentences={[]}
        unclearMarks={[
          {
            id: "unclear-1",
            text: "Unique mobile unclear sentence.",
            markTime: 4,
            sentenceIndex: 3,
            markCount: 2,
            jumpCount: 5,
          },
        ]}
        onFocusLookup={jest.fn()}
        onRemoveLookup={jest.fn()}
        onFocusBookmark={jest.fn()}
        onRemoveBookmark={jest.fn()}
        onPlayUnclearMark={onPlayUnclearMark}
        onRemoveUnclearMark={jest.fn()}
      />,
    );

    expect(screen.getByText("0:04")).toBeVisible();
    expect(screen.getByText("mark ×2")).toBeVisible();
    expect(screen.getByText("jump ×5")).toBeVisible();
    expect(screen.queryByText("Unique mobile unclear sentence.")).toBeNull();

    fireEvent.press(screen.getByLabelText("Show unclear transcript"));
    expect(screen.getByText("Unique mobile unclear sentence.")).toBeTruthy();
    expect(screen.getByText("Mask")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("Play unclear mark at 0:04"));
    expect(onPlayUnclearMark).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "unclear-1" }),
      1,
    );
    fireEvent.press(
      screen.getByLabelText("Replay unclear mark at 0:04 at 0.8×"),
    );
    expect(onPlayUnclearMark).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "unclear-1" }),
      0.8,
    );
    fireEvent.press(
      screen.getByLabelText("Replay unclear mark at 0:04 at 0.6×"),
    );
    expect(onPlayUnclearMark).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: "unclear-1" }),
      0.6,
    );
    expect(
      StyleSheet.flatten(
        screen.getByTestId("study-basket-unclear-play-unclear-1").props.style,
      ),
    ).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.card,
      borderColor: colorTokensByTheme.light.border.default,
    });
  });

  it("opens populated content after hydration without overriding an explicit empty-tab choice", () => {
    const props = {
      lookupItems: [],
      bookmarkedSentences: [],
      unclearMarks: [],
      onFocusLookup: jest.fn(),
      onRemoveLookup: jest.fn(),
      onFocusBookmark: jest.fn(),
      onRemoveBookmark: jest.fn(),
      onPlayUnclearMark: jest.fn(),
      onRemoveUnclearMark: jest.fn(),
    };
    const { rerender } = render(<StudyBasketDrawerContent {...props} />);
    expect(
      screen.getByRole("tab", { name: "Lookups (0)", selected: true }),
    ).toBeTruthy();
    const marks = [
      { id: "mark-1", text: "A difficult sentence.", markTime: 5 },
    ];
    rerender(<StudyBasketDrawerContent {...props} unclearMarks={marks} />);
    expect(
      screen.getByRole("tab", { name: "Unclear Marks (1)", selected: true }),
    ).toBeTruthy();
    expect(screen.getByText("A difficult sentence.")).toBeVisible();
    expect(screen.queryByText("mark ×1")).toBeNull();
    expect(screen.queryByText("jump ×0")).toBeNull();
    expect(
      screen.queryByText(
        "Click words or collocations in active subtitle lines.",
      ),
    ).toBeNull();
    expect(
      screen.queryByText("Bookmark useful subtitle sentences first."),
    ).toBeNull();
    expect(
      screen.queryByText(
        "Collect lookup history, saved lines, and unclear marks while you study.",
      ),
    ).toBeNull();

    fireEvent.press(screen.getByRole("tab", { name: "Lookups (0)" }));
    rerender(<StudyBasketDrawerContent {...props} unclearMarks={[...marks]} />);
    expect(
      screen.getByRole("tab", { name: "Lookups (0)", selected: true }),
    ).toBeTruthy();
    expect(
      screen.getByText("Click words or collocations in active subtitle lines."),
    ).toBeVisible();
    expect(screen.queryByText("A difficult sentence.")).toBeNull();
  });

  it("keeps basket action colors in explicit React Native styles", () => {
    const props = {
      studyBasket: [
        {
          id: "basket-1",
          text: "Listeners infer meaning from context.",
          startTime: 4,
          endTime: 8,
          segmentIndex: 1,
        },
      ],
      bookmarkedSentencesCount: 1,
      activeWordbookSet: new Set(["context"]),
      addToReviewPending: false,
      addCollectedToReviewPending: false,
      onAddSelectionToBasket: jest.fn(),
      onToggleSelectedBookmark: jest.fn(),
      onAddCollectedToReview: jest.fn(),
      onAddItemToReview: jest.fn(),
      onFocusItem: jest.fn(),
      onClearStudyBasket: jest.fn(),
      onRemoveStudyBasketItem: jest.fn(),
    };
    const { rerender } = render(
      <StudyBasketPanel {...props} selectedSegmentBookmarked />,
    );

    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-add-selection").props.style,
      ),
    ).toMatchObject(
      StyleSheet.flatten(nativeWindFallbacksByTheme.light.primarySoft),
    );
    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-add-item-to-review-basket-1").props.style,
      ),
    ).toMatchObject(
      StyleSheet.flatten(nativeWindFallbacksByTheme.light.infoSoft),
    );
    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-focus-item-basket-1").props.style,
      ),
    ).toMatchObject(
      StyleSheet.flatten(nativeWindFallbacksByTheme.light.primarySoft),
    );
    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-add-all-to-review").props.style,
      ),
    ).toMatchObject(
      StyleSheet.flatten(nativeWindFallbacksByTheme.light.infoSoft),
    );
    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-toggle-bookmark").props.style,
      ),
    ).toMatchObject(
      StyleSheet.flatten(nativeWindFallbacksByTheme.light.infoSoft),
    );

    rerender(<StudyBasketPanel {...props} selectedSegmentBookmarked={false} />);

    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-toggle-bookmark").props.style,
      ),
    ).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.raised,
      borderColor: colorTokensByTheme.light.border.default,
    });
  });
});
