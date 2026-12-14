import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { LegendListProps } from "@legendapp/list/react-native";
import { StyleSheet, Text } from "react-native";
import { type ReactNode, useState } from "react";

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

const mockScrollToEnd = jest.fn();
const mockScrollToIndex = jest.fn();
const mockScrollToOffset = jest.fn();
const mockListLayout = {
  start: -1,
  positionAtIndex: (index: number) => index * 100,
};

jest.mock("@legendapp/list/react-native", () => {
  const { Fragment, forwardRef, useImperativeHandle } =
    jest.requireActual<typeof import("react")>("react");
  const { View } =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    LegendList: forwardRef(function MockList(
      props: LegendListProps<unknown>,
      ref,
    ) {
      const {
        data,
        keyExtractor,
        renderItem,
        ListHeaderComponent,
        ListEmptyComponent,
      } = props;
      useImperativeHandle(ref, () => ({
        getState: () => mockListLayout,
        scrollToEnd: mockScrollToEnd,
        scrollToIndex: mockScrollToIndex,
        scrollToOffset: mockScrollToOffset,
      }));
      return (
        <View {...props}>
          {ListHeaderComponent as ReactNode}
          {data.length === 0
            ? (ListEmptyComponent as ReactNode)
            : data.map((item, index) => (
                <Fragment key={keyExtractor?.(item, index) ?? index}>
                  {renderItem({
                    data,
                    item,
                    index,
                    type: undefined,
                    extraData: props.extraData,
                  })}
                </Fragment>
              ))}
        </View>
      );
    }),
  };
});

const emptyDrawerProps = {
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

const scrollEvent = (offset: number, contentHeight = 2400) => ({
  nativeEvent: {
    contentOffset: { x: 0, y: offset },
    contentSize: { width: 390, height: contentHeight },
    layoutMeasurement: { width: 390, height: 300 },
  },
});

beforeEach(() => {
  jest.clearAllMocks();
  mockListLayout.start = -1;
});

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
  it("gives the virtualized list every row and restores each category independently", () => {
    const lookupItems = Array.from({ length: 40 }, (_, index) => ({
      key: `word-${index}`,
      kind: "phrase" as const,
      learningLanguage: "en" as const,
      canonicalText: `lookup ${index}`,
      text: `Lookup ${index}`,
      sentence: "A lookup context.",
      sentenceIndex: index,
      sourceId: "podcast:1:1",
      count: 1,
    }));
    const bookmarkedSentences = Array.from({ length: 40 }, (_, index) => ({
      id: `saved-${index}`,
      text: `Saved sentence ${index}.`,
      startTime: index,
      endTime: index + 1,
      segmentIndex: index,
    }));
    const unclearMarks = Array.from({ length: 40 }, (_, index) => ({
      id: `mark-${index}`,
      text: `Unclear sentence ${index}.`,
      markTime: index,
    }));
    const onFocusBookmark = jest.fn();
    render(
      <StudyBasketDrawerContent
        {...emptyDrawerProps}
        lookupItems={lookupItems}
        bookmarkedSentences={bookmarkedSentences}
        unclearMarks={unclearMarks}
        onFocusBookmark={onFocusBookmark}
      />,
    );

    fireEvent.press(screen.getByRole("tab", { name: "Saved Sentences (40)" }));
    expect(screen.getByTestId("study-basket-list").props.data).toBe(
      bookmarkedSentences,
    );
    expect(mockScrollToOffset).toHaveBeenLastCalledWith({
      offset: 0,
      animated: false,
    });
    fireEvent.scroll(
      screen.getByTestId("study-basket-list"),
      scrollEvent(3700, 4000),
    );
    fireEvent.press(
      screen.getByRole("button", {
        name: "Open saved sentence Saved sentence 39.",
      }),
    );
    expect(onFocusBookmark).toHaveBeenCalledWith(bookmarkedSentences[39]);
    expect(mockScrollToOffset).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByRole("tab", { name: "Unclear Marks (40)" }));
    expect(screen.getByTestId("study-basket-list").props.data).toHaveLength(40);
    expect(mockScrollToOffset).toHaveBeenLastCalledWith({
      offset: 0,
      animated: false,
    });
    fireEvent.scroll(screen.getByTestId("study-basket-list"), scrollEvent(600));

    fireEvent.press(screen.getByRole("tab", { name: "Saved Sentences (40)" }));
    expect(mockScrollToEnd).toHaveBeenCalledWith({ animated: false });
    fireEvent.press(screen.getByRole("tab", { name: "Unclear Marks (40)" }));
    expect(mockScrollToOffset).toHaveBeenLastCalledWith({
      offset: 600,
      animated: false,
    });
    fireEvent.press(screen.getByRole("tab", { name: "Lookups (40)" }));
    expect(screen.getByTestId("study-basket-list").props.data).toBe(
      lookupItems,
    );
  });

  it("restores the same row after insertions and ignores offsets before the list is ready", () => {
    const retainedState: StudyBasketDrawerState = {};
    const lookupItems = Array.from({ length: 20 }, (_, index) => ({
      key: `word-${index}`,
      kind: "phrase" as const,
      learningLanguage: "en" as const,
      canonicalText: `lookup ${index}`,
      text: `Lookup ${index}`,
      sentence: "A lookup context.",
      sentenceIndex: index,
      sourceId: "podcast:1:1",
      count: 1,
    }));
    const drawer = (items = lookupItems) => (
      <StudyBasketDrawerContent
        {...emptyDrawerProps}
        lookupItems={items}
        retainedState={retainedState}
      />
    );
    const first = render(drawer());
    const list = screen.getByTestId("study-basket-list");
    mockListLayout.start = 11;
    act(() => list.props.onMetricsChange({ headerSize: 68 }));
    // Row 11 starts at 1180 points, making its top 20 points above the viewport.
    fireEvent.scroll(list, scrollEvent(1200));
    first.unmount();

    const reordered = [{ ...lookupItems[0], key: "added" }, ...lookupItems];
    render(drawer(reordered));
    const reopened = screen.getByTestId("study-basket-list", {
      includeHiddenElements: true,
    });
    expect(reopened.props.initialScrollIndex).toEqual({
      index: 12,
      viewOffset: -20,
      viewPosition: 0,
    });
    expect(reopened).not.toBeVisible();
    fireEvent.scroll(reopened, scrollEvent(200));
    expect(retainedState.scrollPositions?.lookups?.offset).toBe(1200);
    act(() => reopened.props.onLoad());
    expect(screen.getByTestId("study-basket-list")).toBeVisible();

    fireEvent.scroll(reopened, scrollEvent(1470));
    expect(retainedState.scrollPositions?.lookups?.offset).toBe(1470);
    expect(mockScrollToIndex).not.toHaveBeenCalled();
    expect(mockScrollToOffset).not.toHaveBeenCalled();
  });

  it("starts directly at the end when the last saved row is still present", () => {
    const lookup = {
      key: "last",
      kind: "word" as const,
      learningLanguage: "en" as const,
      canonicalText: "example",
      text: "example",
      sentence: "A short example.",
      sentenceIndex: 0,
      sourceId: "podcast:1:1",
      count: 1,
    };
    const retainedState: StudyBasketDrawerState = {
      selectedSection: "lookups",
      scrollPositions: { lookups: { offset: 1200, endKey: "last" } },
    };
    const drawer = (lookupItems = [lookup]) => (
      <StudyBasketDrawerContent
        {...emptyDrawerProps}
        retainedState={retainedState}
        lookupItems={lookupItems}
      />
    );
    const first = render(drawer());
    expect(
      screen.getByTestId("study-basket-list", { includeHiddenElements: true })
        .props.initialScrollAtEnd,
    ).toBe(true);
    first.unmount();

    render(drawer([{ ...lookup, key: "new-last" }]));
    const shortened = screen.getByTestId("study-basket-list", {
      includeHiddenElements: true,
    });
    expect(shortened.props.initialScrollAtEnd).toBeUndefined();
    expect(shortened.props.initialScrollOffset).toBe(1200);
    act(() => shortened.props.onLoad());
    expect(
      screen.getByRole("button", { name: "Open lookup example" }),
    ).toBeVisible();
  });

  it("shows one category at a time while preserving header state and selected tab semantics", () => {
    render(
      <StudyBasketDrawerContent
        header={<StatefulBasketHeader />}
        lookupItems={[
          {
            key: "lookup-1",
            kind: "phrase",
            learningLanguage: "en",
            canonicalText: "mobile lookup",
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
            kind: "phrase",
            learningLanguage: "en",
            canonicalText: "mobile lookup",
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
    });
    expect(
      screen.getByLabelText("Open lookup mobile lookup").props
        .accessibilityState,
    ).toMatchObject({ selected: true });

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
