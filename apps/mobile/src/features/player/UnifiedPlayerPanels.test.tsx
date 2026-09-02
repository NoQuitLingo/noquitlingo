import { render } from "@testing-library/react-native/pure";
import { StyleSheet, Text } from "react-native";
import { describe, expect, it, vi } from "vitest";

import { colorTokensByTheme, rgbaToken } from "../../styles/tokens";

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
    expect(
      view.getByTestId("masked-transcript-placeholder", {
        includeHiddenElements: true,
      }).props.accessibilityElementsHidden,
    ).toBe(true);
    expect(
      view.getByTestId("masked-transcript-text", {
        includeHiddenElements: true,
      }).props.accessible,
    ).toBe(false);
    expect(view.queryByText("12s")).toBeNull();
    expect(view.queryByText("18s")).toBeNull();
  });

  it("preserves exact sentence geometry and obscures only the paint layer", () => {
    const view = render(
      <UnifiedPlayerSegmentRow
        segment={segment}
        selected
        wordbookHighlights={new Set()}
        transcriptVisibility="mask"
        onPress={vi.fn()}
      />,
    );

    const maskedText = view.getByTestId("masked-transcript-text", {
      includeHiddenElements: true,
    });
    expect(
      view.getByText(segment.text, { includeHiddenElements: true }),
    ).toBeTruthy();

    const maskedContent = view.getByTestId("masked-transcript-content", {
      includeHiddenElements: true,
    });
    expect(maskedContent.props.pointerEvents).toBe("none");
    expect(StyleSheet.flatten(maskedContent.props.style)).toMatchObject({
      filter: [{ blur: 4 }],
      opacity: 0.78,
    });

    const veil = view.getByTestId("masked-transcript-veil", {
      includeHiddenElements: true,
    });
    expect(veil.props.pointerEvents).toBe("none");
    expect(StyleSheet.flatten(veil.props.style)).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.surface.cardRgb,
        0.16,
      ),
      bottom: 0,
      left: 0,
      position: "absolute",
      right: 0,
      top: 0,
    });
  });

  it("uses the same supplied text renderer before and after reveal", () => {
    const renderText = vi.fn((item: typeof segment) => (
      <Text testID="custom-transcript-renderer">{item.text}</Text>
    ));
    const view = render(
      <UnifiedPlayerSegmentRow
        segment={segment}
        selected
        wordbookHighlights={new Set()}
        transcriptVisibility="mask"
        onPress={vi.fn()}
        renderText={renderText}
      />,
    );

    expect(
      view.getByTestId("custom-transcript-renderer", {
        includeHiddenElements: true,
      }).props.children,
    ).toBe(segment.text);

    view.rerender(
      <UnifiedPlayerSegmentRow
        segment={segment}
        selected
        wordbookHighlights={new Set()}
        transcriptVisibility="mask"
        transcriptRevealed
        onPress={vi.fn()}
        renderText={renderText}
      />,
    );

    expect(view.getByTestId("custom-transcript-renderer").props.children).toBe(
      segment.text,
    );
    expect(renderText).toHaveBeenCalledTimes(2);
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
