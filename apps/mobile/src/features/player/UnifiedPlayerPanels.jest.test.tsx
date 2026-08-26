import { fireEvent, render, screen } from "@testing-library/react-native";

import { StudyBasketDrawerContent } from "./UnifiedPlayerPanels";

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
});
