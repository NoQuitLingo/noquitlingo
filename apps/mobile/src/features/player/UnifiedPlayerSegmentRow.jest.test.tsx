import { useEffect, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Pressable, Text, View } from "react-native";

import { UnifiedPlayerSegmentRow } from "./UnifiedPlayerPanels";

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

it("preserves the text renderer through Show, Mask, and a temporary peek", () => {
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

  for (let cycle = 0; cycle < 2; cycle++) {
    fireEvent.press(screen.getByRole("button", { name: "Show" }));
    expect(screen.getByText(segment.text)).toBeTruthy();
    expect(screen.getByText("12s")).toBeTruthy();
    expect(screen.getByText("18s")).toBeTruthy();
    expect(screen.queryByLabelText("Masked transcript sentence")).toBeNull();
    expect(row.props.accessibilityLabel).toBe("");

    fireEvent.press(screen.getByRole("button", { name: "Mask" }));
    expect(screen.queryByText(segment.text)).toBeNull();
    expect(screen.queryByText("12s")).toBeNull();
    expect(screen.queryByText("18s")).toBeNull();

    fireEvent.press(screen.getByLabelText("Masked transcript sentence"));
    expect(screen.getByText(segment.text)).toBeTruthy();
    expect(screen.queryByLabelText("Masked transcript sentence")).toBeNull();
    expect(row.props.accessibilityLabel).toBe("");
    expect(screen.queryByText("12s")).toBeNull();
    expect(screen.queryByText("18s")).toBeNull();
    expect(onMount).toHaveBeenCalledTimes(1);
    expect(onUnmount).not.toHaveBeenCalled();
  }
});
