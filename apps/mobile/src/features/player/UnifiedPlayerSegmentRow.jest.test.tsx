import { useCallback, useEffect, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";

import { UnifiedPlayerSegmentRow } from "./UnifiedPlayerPanels";
import { useEventCallback } from "../../hooks/useEventCallback";
import type { SegmentItem } from "./unifiedPlayerTypes";

jest.mock("lucide-react-native", () => ({
  Bookmark: () => null,
  Scissors: () => null,
}));

const segment = {
  id: "stable-transcript",
  text: "Keep this playing sentence mounted through every visibility change.",
  startTime: 12,
  endTime: 18,
  segmentIndex: 1,
};
const wordbookHighlights = new Set<string>();

it("skips clock-only row work while lookup and seek read the latest committed playback state", () => {
  const renderedText = jest.fn();
  const lookup = jest.fn();
  const seek = jest.fn();
  function Player({
    position,
    title,
    decoration = "plain",
    selected = true,
  }: {
    position: number;
    title: string;
    decoration?: string;
    selected?: boolean;
  }) {
    const onLookup = useEventCallback((item: SegmentItem) =>
      lookup({
        position,
        title,
        segment: item.id,
      }),
    );
    const onSeek = useEventCallback((item: SegmentItem) =>
      seek({
        from: position,
        title,
        to: item.startTime,
      }),
    );
    const renderText = useCallback(
      (item: SegmentItem) => {
        renderedText();
        return (
          <Pressable
            accessibilityLabel="Look up sentence"
            onPress={() => onLookup(item)}
          >
            <Text>{`${decoration}: ${item.text}`}</Text>
          </Pressable>
        );
      },
      [decoration, onLookup],
    );
    return (
      <UnifiedPlayerSegmentRow
        segment={segment}
        selected={selected}
        wordbookHighlights={wordbookHighlights}
        transcriptVisibility="show"
        onPress={onSeek}
        renderText={renderText}
      />
    );
  }
  const view = render(<Player position={12} title="Old title" />);
  expect(renderedText).toHaveBeenCalledTimes(1);
  for (const position of [13, 14, 15]) {
    view.rerender(<Player position={position} title="Current title" />);
  }
  expect(renderedText).toHaveBeenCalledTimes(1);
  fireEvent.press(screen.getByLabelText("Look up sentence"));
  expect(lookup).toHaveBeenLastCalledWith({
    position: 15,
    title: "Current title",
    segment: segment.id,
  });
  fireEvent.press(screen.getByText("12s"));
  expect(seek).toHaveBeenLastCalledWith({
    from: 15,
    title: "Current title",
    to: 12,
  });
  view.rerender(
    <Player position={16} title="Current title" decoration="highlighted" />,
  );
  expect(screen.getByText(`highlighted: ${segment.text}`)).toBeVisible();
  expect(renderedText).toHaveBeenCalledTimes(2);
  view.rerender(
    <Player
      position={16}
      title="Current title"
      decoration="highlighted"
      selected={false}
    />,
  );
  expect(renderedText).toHaveBeenCalledTimes(3);
});

it("shows a saved marker on an inactive bookmarked row without a row action", () => {
  const onPress = jest.fn();
  const row = (isBookmarked: boolean) => (
    <UnifiedPlayerSegmentRow
      segment={segment}
      selected={false}
      isBookmarked={isBookmarked}
      wordbookHighlights={wordbookHighlights}
      transcriptVisibility="show"
      onPress={onPress}
    />
  );
  const { rerender } = render(row(true));

  expect(screen.getByRole("image", { name: "Saved" })).toBeVisible();

  rerender(row(false));
  expect(screen.queryByRole("image", { name: "Saved" })).toBeNull();
});

it("excludes default masked text from accessibility", () => {
  render(
    <UnifiedPlayerSegmentRow
      segment={segment}
      selected
      wordbookHighlights={wordbookHighlights}
      transcriptVisibility="mask"
      onPress={jest.fn()}
    />,
  );
  expect(
    screen.getByTestId("masked-transcript-text", {
      includeHiddenElements: true,
    }).props.accessible,
  ).toBe(false);
});

it("preserves the text renderer and reveals timestamps and the saved marker with the sentence", () => {
  const onMount = jest.fn();
  const onUnmount = jest.fn();
  function Sentence() {
    useEffect(() => {
      onMount();
      return onUnmount;
    }, []);
    return <Text>{segment.text}</Text>;
  }
  const renderText = () => <Sentence />;

  function Player() {
    const [visibility, setVisibility] = useState<"show" | "mask">("mask");
    const [revealed, setRevealed] = useState(false);
    const action = visibility === "mask" ? "Show" : "Mask";
    return (
      <View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={action}
          onPress={() => {
            setRevealed(false);
            setVisibility(visibility === "mask" ? "show" : "mask");
          }}
        >
          <Text>{action}</Text>
        </Pressable>
        <UnifiedPlayerSegmentRow
          segment={segment}
          selected
          isBookmarked
          wordbookHighlights={wordbookHighlights}
          transcriptVisibility={visibility}
          transcriptRevealed={revealed}
          onPress={() => setRevealed(true)}
          renderText={renderText}
        />
      </View>
    );
  }

  render(<Player />);
  expect(screen.queryByText(segment.text)).toBeNull();
  expect(screen.queryByText("12s")).toBeNull();
  expect(screen.queryByText("18s")).toBeNull();
  const row = screen.getByLabelText("Masked transcript sentence");
  const timeline = screen.getByTestId("transcript-timeline-slot");
  const paint = screen.getByTestId("transcript-text-content", {
    includeHiddenElements: true,
  });
  expect(paint.props.pointerEvents).toBe("none");
  expect(StyleSheet.flatten(paint.props.style).filter[0].blur).toBeGreaterThan(
    0,
  );
  expect(
    screen.getByText(segment.text, { includeHiddenElements: true }),
  ).toBeTruthy();
  expect(
    screen.getByTestId("transcript-text-frame", {
      includeHiddenElements: true,
    }).props.accessibilityElementsHidden,
  ).toBe(true);
  expect(
    screen.getByTestId("masked-transcript-veil", {
      includeHiddenElements: true,
    }).props.pointerEvents,
  ).toBe("none");
  for (const testID of ["transcript-start-time", "transcript-end-time"]) {
    const timestamp = screen.getByTestId(testID, {
      includeHiddenElements: true,
    });
    expect(timestamp.props.accessibilityElementsHidden).toBe(true);
    expect(
      StyleSheet.flatten(timestamp.props.style).filter[0].blur,
    ).toBeGreaterThan(0);
  }

  for (let cycle = 0; cycle < 2; cycle++) {
    fireEvent.press(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByText(segment.text)).toBeTruthy();
    expect(screen.getByText("12s")).toBeTruthy();
    expect(screen.getByText("18s")).toBeTruthy();
    expect(screen.getByRole("image", { name: "Saved" })).toBeVisible();
    expect(screen.getByTestId("transcript-timeline-slot")).toBe(timeline);
    expect(screen.queryByLabelText("Masked transcript sentence")).toBeNull();
    expect(row.props.accessibilityLabel).toBe("");

    fireEvent.press(screen.getByRole("button", { name: "Mask" }));
    expect(screen.queryByText(segment.text)).toBeNull();
    expect(screen.queryByText("12s")).toBeNull();
    expect(screen.queryByText("18s")).toBeNull();
    expect(screen.queryByRole("image", { name: "Saved" })).toBeNull();

    fireEvent.press(screen.getByLabelText("Masked transcript sentence"));
    expect(screen.getByText(segment.text)).toBeTruthy();
    expect(screen.getByRole("image", { name: "Saved" })).toBeVisible();
    expect(screen.queryByLabelText("Masked transcript sentence")).toBeNull();
    expect(row.props.accessibilityLabel).toBe("");
    expect(screen.getByText("12s")).toBeTruthy();
    expect(screen.getByText("18s")).toBeTruthy();
    expect(
      screen.getByTestId("transcript-text-content").props.pointerEvents,
    ).toBe("auto");
    expect(onMount).toHaveBeenCalledTimes(1);
    expect(onUnmount).not.toHaveBeenCalled();
  }
});
