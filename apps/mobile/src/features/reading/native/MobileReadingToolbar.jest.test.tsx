import React from "react";
import {
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";

import { MobileReadingToolbar } from "./MobileReadingToolbar";

jest.mock("lucide-react-native", () => ({
  ChevronLeft: () => null,
  GraduationCap: () => null,
  Highlighter: () => null,
  Languages: () => null,
  List: () => null,
  Zap: () => null,
}));

describe("MobileReadingToolbar", () => {
  it("keeps the wordbook highlight toggle without match-count status", () => {
    const onToggleHighlights = jest.fn();
    const onToggleWordWise = jest.fn();

    render(
      <MobileReadingToolbar
        effectiveMarkerModeEnabled={false}
        isContentReviewMode={false}
        readerChromeState={{
          readerMode: "prose",
          showTextLearningControls: true,
          canUseSentenceTracker: true,
        }}
        readingSentenceStudySourceId={null}
        showHighlights
        tocItemsCount={3}
        tocNavigableCount={3}
        onBack={jest.fn()}
        onOpenSentenceStudy={jest.fn()}
        onOpenToc={jest.fn()}
        onToggleHighlights={onToggleHighlights}
        onToggleMarkerMode={jest.fn()}
        wordWiseEnabled
        onToggleWordWise={onToggleWordWise}
      />,
    );

    expect(screen.queryByText("Wordbook")).toBeNull();
    expect(screen.queryByText(/matches/i)).toBeNull();

    const actions = screen.getByTestId("mobile-reader-actions");
    expect(actions.props.className).toContain("ms-auto");

    const toggle = within(actions).getByLabelText("Toggle wordbook highlights");
    expect(toggle.props.accessibilityState).toEqual({ checked: true });
    expect(within(actions).getByLabelText("Marker mode off")).toBeTruthy();
    expect(within(actions).getByText("3")).toBeTruthy();

    fireEvent.press(toggle);
    expect(onToggleHighlights).toHaveBeenCalledTimes(1);
    const wordWise = within(actions).getByLabelText("Show WordWise hints");
    expect(wordWise.props.accessibilityState).toEqual({ selected: true });
    fireEvent.press(wordWise);
    expect(onToggleWordWise).toHaveBeenCalledTimes(1);
  });
});
