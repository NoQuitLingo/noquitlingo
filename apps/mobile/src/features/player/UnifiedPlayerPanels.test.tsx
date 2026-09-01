import { render } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => import("../../test/reactNativeModuleMock"));

vi.mock("lucide-react-native", async () => {
  const React = await import("react");
  const { View } = await import("react-native");
  const Icon = (props: Record<string, unknown>) =>
    React.createElement(View, { ...props, testID: "mock-icon" });

  return {
    Bookmark: Icon,
    Flag: Icon,
    Plus: Icon,
    Repeat: Icon,
    Scissors: Icon,
    Trash2: Icon,
  };
});

import { UnifiedPlayerSegmentRow } from "./UnifiedPlayerPanels";

describe("UnifiedPlayerSegmentRow", () => {
  const segment = {
    id: "segment-1",
    text: "The sentence should stay hidden while the listener is in Mask.",
    startTime: 12,
    endTime: 18,
    segmentIndex: 1,
  };

  it("hides both sentence text and timestamps in Mask", () => {
    const view = render(
      <UnifiedPlayerSegmentRow
        segment={segment}
        selected
        wordbookHighlights={new Set()}
        transcriptVisibility="mask"
        onPress={vi.fn()}
      />,
    );

    expect(view.getByLabelText("Masked transcript sentence")).toBeTruthy();
    expect(view.queryByText(segment.text)).toBeNull();
    expect(view.queryByText("12s")).toBeNull();
    expect(view.queryByText("18s")).toBeNull();
  });

  it("keeps timestamps hidden when a Mask row is temporarily revealed", () => {
    const view = render(
      <UnifiedPlayerSegmentRow
        segment={segment}
        selected
        wordbookHighlights={new Set()}
        transcriptVisibility="mask"
        transcriptRevealed
        onPress={vi.fn()}
      />,
    );

    expect(view.getByText(segment.text)).toBeTruthy();
    expect(view.queryByText("12s")).toBeNull();
    expect(view.queryByText("18s")).toBeNull();
  });
});
