import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useReaderChrome } from "@noquitlingo/shared/reader-chrome";
import { CollapsibleReadingToolbar } from "./CollapsibleReadingToolbar";
import { NativeReadingRenderer } from "./NativeReadingRenderer";
import type { NativeParagraphNode } from "./types";

jest.mock("react-native-gesture-handler", () => ({
  GestureDetector: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock("./ReadingContinuation", () => ({
  useReadingContinuation: () => ({
    gesture: {},
    updateScrollGeometry: jest.fn(),
    setViewportHeight: jest.fn(),
    setContentHeight: jest.fn(),
    resetPullProgress: jest.fn(),
  }),
}));
const nodes: NativeParagraphNode[] = [
  {
    kind: "paragraph",
    nodeId: "paragraph:0",
    blockIndex: 0,
    sentenceStartIndex: 0,
    sentenceEndIndex: 0,
    sentences: ["A stable paragraph."],
  },
];
function Reader() {
  const chrome = useReaderChrome("book");
  const [height, setHeight] = useState(56);
  return (
    <View style={{ flex: 1 }}>
      <CollapsibleReadingToolbar
        hidden={chrome.data.hidden}
        height={height}
        onHeightChange={setHeight}
      >
        <Pressable accessibilityRole="button">
          <Text>Reader tools</Text>
        </Pressable>
      </CollapsibleReadingToolbar>
      <NativeReadingRenderer
        nodes={nodes}
        sentenceToNodeIndex={{ 0: 0 }}
        contentTopInset={height}
        onScrollPositionChange={chrome.actions.scrollTo}
      />
    </View>
  );
}

it("folds only for native user scrolling without remounting text or changing list insets", () => {
  jest.useFakeTimers();
  const view = render(<Reader />);
  try {
    const list = screen.getByTestId("native-reading-list");
    const sentence = screen.getByTestId("sentence-0");
    const scroll = (y: number) =>
      fireEvent.scroll(list, {
        nativeEvent: {
          contentOffset: { y },
          contentSize: { height: 2000, width: 390 },
          layoutMeasurement: { height: 800, width: 390 },
        },
      });
    scroll(0);
    scroll(300); // restore/layout scroll, not a gesture
    expect(screen.getByRole("button", { name: "Reader tools" })).toBeVisible();
    fireEvent(list, "scrollBeginDrag");
    scroll(340);
    expect(screen.queryByRole("button", { name: "Reader tools" })).toBeNull();
    const toolbar = screen.getByTestId("reading-collapsible-toolbar", {
      includeHiddenElements: true,
    });
    expect(StyleSheet.flatten(toolbar.props.style).position).toBe("absolute");
    expect(StyleSheet.flatten(toolbar.props.style).height).toBeUndefined();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("native-reading-list").props.contentContainerStyle,
      ).paddingTop,
    ).toBe(56);
    expect(screen.getByTestId("sentence-0")).toBe(sentence);
    scroll(320);
    expect(screen.getByRole("button", { name: "Reader tools" })).toBeVisible();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("native-reading-list").props.contentContainerStyle,
      ).paddingTop,
    ).toBe(56);
    expect(screen.getByTestId("sentence-0")).toBe(sentence);
  } finally {
    view.unmount();
    jest.useRealTimers();
  }
});
