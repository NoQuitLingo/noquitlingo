import { fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { nativeWindFallbacks } from "../../styles/nativeWindFallbacks";
import { colorTokens } from "../../styles/tokens";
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
    ).toMatchObject(StyleSheet.flatten(nativeWindFallbacks.primarySoft));
    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-add-item-to-review-basket-1").props.style,
      ),
    ).toMatchObject(StyleSheet.flatten(nativeWindFallbacks.infoSoft));
    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-focus-item-basket-1").props.style,
      ),
    ).toMatchObject(StyleSheet.flatten(nativeWindFallbacks.primarySoft));
    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-add-all-to-review").props.style,
      ),
    ).toMatchObject(StyleSheet.flatten(nativeWindFallbacks.infoSoft));
    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-toggle-bookmark").props.style,
      ),
    ).toMatchObject(StyleSheet.flatten(nativeWindFallbacks.infoSoft));

    rerender(<StudyBasketPanel {...props} selectedSegmentBookmarked={false} />);

    expect(
      StyleSheet.flatten(
        screen.getByTestId("player-toggle-bookmark").props.style,
      ),
    ).toMatchObject({
      backgroundColor: colorTokens.surface.raised,
      borderColor: colorTokens.border.default,
    });
  });
});
