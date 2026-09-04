import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { nativeWindFallbacksByTheme } from "../../styles/nativeWindFallbacks";
import { colorTokensByTheme, rgbaToken } from "../../styles/tokens";
import {
  StudyBasketDrawerContent,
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

describe("StudyBasketDrawerContent", () => {
  it("collapses and expands each section from its heading", () => {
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

    const sections = [
      { name: "Lookups", content: "mobile lookup" },
      { name: "Saved Sentences", content: "Unique mobile saved sentence." },
      { name: "Unclear Marks", content: "Unique mobile unclear sentence." },
    ];

    for (const section of sections) {
      const collapseButton = screen.getByLabelText(`Collapse ${section.name}`);
      expect(collapseButton.props.accessibilityState).toEqual({
        expanded: true,
      });
      expect(screen.getByText(section.content)).toBeTruthy();

      fireEvent.press(collapseButton);

      expect(screen.queryByText(section.content)).toBeNull();
      const expandButton = screen.getByLabelText(`Expand ${section.name}`);
      expect(expandButton.props.accessibilityState).toEqual({
        expanded: false,
      });

      fireEvent.press(expandButton);

      expect(screen.getByText(section.content)).toBeTruthy();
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

    fireEvent.press(
      screen.getByLabelText(
        "Open saved sentence Unique mobile saved sentence.",
      ),
    );
    expect(onFocusBookmark).toHaveBeenCalledTimes(1);

    fireEvent.press(screen.getByLabelText("Remove lookup mobile lookup"));
    fireEvent.press(
      screen.getByLabelText(
        "Remove saved sentence Unique mobile saved sentence.",
      ),
    );
    expect(onRemoveLookup).toHaveBeenCalledWith("lookup-1");
    expect(onRemoveBookmark).toHaveBeenCalledWith("sentence-1");
  });

  it("matches Web unclear-mark metadata and on-demand transcript reveal", () => {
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

    expect(screen.getByText("#3 · 0:04 · mark ×2 · jump ×5")).toBeTruthy();
    expect(screen.queryByText("Unique mobile unclear sentence.")).toBeNull();

    fireEvent.press(screen.getByLabelText("Show unclear transcript"));
    expect(screen.getByText("Unique mobile unclear sentence.")).toBeTruthy();
    expect(screen.getByText("Hide unclear transcript")).toBeTruthy();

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
