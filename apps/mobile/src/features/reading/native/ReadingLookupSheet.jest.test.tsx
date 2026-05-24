import React, { act, type ReactNode } from "react";
import { ScrollView } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ReadingLookupSheet } from "./ReadingLookupSheet";

const initialSafeAreaMetrics = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 24, right: 0, bottom: 24, left: 0 },
};

function renderWithSafeArea(element: React.ReactElement) {
  return render(element, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <SafeAreaProvider initialMetrics={initialSafeAreaMetrics}>
        {children}
      </SafeAreaProvider>
    ),
  });
}

function makePanResponderEvent(previousPageY: number, currentPageY: number, time: number) {
  return {
    nativeEvent: {
      touches: [{ pageX: 0, pageY: currentPageY }],
    },
    touchHistory: {
      touchBank: [
        {
          touchActive: true,
          previousPageX: 0,
          previousPageY,
          currentPageX: 0,
          currentPageY,
          previousTimeStamp: time - 1,
          currentTimeStamp: time,
        },
      ],
      numberActiveTouches: 1,
      indexOfSingleActiveTouch: 0,
      mostRecentTimeStamp: time,
    },
  } as any;
}

describe("ReadingLookupSheet under Jest", () => {
  it("shows lookup rows and emits jump and delete actions", () => {
    const onJumpToSentence = jest.fn();
    const onDeleteItem = jest.fn();

    renderWithSafeArea(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[
          {
            key: "id:1",
            id: 1,
            text: "clarity",
            sentence: "Focus on clarity.",
            sentenceIndex: 4,
            sourceId: "epub:book:1",
            createdAt: "2026-04-22T10:00:00.000Z",
            count: 2,
          },
        ]}
        onClose={jest.fn()}
        onJumpToSentence={onJumpToSentence}
        onDeleteItem={onDeleteItem}
      />,
    );

    expect(screen.getByText("clarity")).toBeTruthy();
    expect(screen.getByText("Focus on clarity.")).toBeTruthy();

    fireEvent.press(screen.getByTestId("lookup-jump-id:1"));
    fireEvent.press(screen.getByTestId("lookup-delete-id:1"));

    expect(onJumpToSentence).toHaveBeenCalledWith(4);
    expect(onDeleteItem).toHaveBeenCalledWith(
      expect.objectContaining({ key: "id:1" }),
    );
  });

  it("renders a stable empty state when no lookups exist", () => {
    renderWithSafeArea(
      <ReadingLookupSheet
        visible={true}
        loadFailed={true}
        items={[]}
        onClose={jest.fn()}
        onJumpToSentence={jest.fn()}
        onDeleteItem={jest.fn()}
      />,
    );

    expect(
      screen.getByText("Could not load lookup history right now."),
    ).toBeTruthy();
  });

  it("keeps the lookup list in a bounded scroll area with bottom padding", () => {
    const view = renderWithSafeArea(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={Array.from({ length: 12 }, (_, index) => ({
          key: `id:${index}`,
          id: index,
          text: `word ${index}`,
          sentence: `Sentence ${index}.`,
          sentenceIndex: index,
          sourceId: "epub:book:1",
          createdAt: "2026-04-22T10:00:00.000Z",
          count: 1,
        }))}
        onClose={jest.fn()}
        onJumpToSentence={jest.fn()}
        onDeleteItem={jest.fn()}
      />,
    );

    const scrollView = view.UNSAFE_getByType(ScrollView);

    expect(scrollView.props.style).toMatchObject({ flexShrink: 1 });
    expect(scrollView.props.contentContainerStyle).toMatchObject({
      paddingBottom: expect.any(Number),
    });
  });

  it("closes from a downward drag on the visible handle area", async () => {
    jest.useFakeTimers();
    const onClose = jest.fn();
    try {
      renderWithSafeArea(
        <ReadingLookupSheet
          visible={true}
          loadFailed={false}
          items={[]}
          onClose={onClose}
          onJumpToSentence={jest.fn()}
          onDeleteItem={jest.fn()}
        />,
      );

      const dragArea = screen.getByTestId("lookup-drag-area");

      const startEvent = makePanResponderEvent(0, 0, 1);
      const moveIntentEvent = makePanResponderEvent(0, 24, 2);
      const moveEvent = makePanResponderEvent(24, 144, 3);

      dragArea.props.onStartShouldSetResponderCapture(startEvent);
      expect(dragArea.props.onStartShouldSetResponder(startEvent)).toBe(true);
      dragArea.props.onMoveShouldSetResponderCapture(moveIntentEvent);
      expect(dragArea.props.onMoveShouldSetResponder(moveIntentEvent)).toBe(true);
      expect(typeof dragArea.props.onResponderMove).toBe("function");

      await act(async () => {
        dragArea.props.onResponderMove(moveEvent);
        dragArea.props.onResponderRelease(moveEvent);
        jest.runOnlyPendingTimers();
      });

      const backdrop = screen.getByTestId("lookup-backdrop");
      expect(backdrop.props.pointerEvents).toBe("none");
      expect(backdrop.props.style).toMatchObject({
        backgroundColor: "transparent",
      });
      expect(onClose).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("only mounts the sheet when visible is true", () => {
    const view = renderWithSafeArea(
      <ReadingLookupSheet
        visible={false}
        loadFailed={false}
        items={[]}
        onClose={jest.fn()}
        onJumpToSentence={jest.fn()}
        onDeleteItem={jest.fn()}
      />,
    );

    expect(screen.queryByTestId("lookup-modal")).toBeNull();

    view.rerender(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[]}
        onClose={jest.fn()}
        onJumpToSentence={jest.fn()}
        onDeleteItem={jest.fn()}
      />,
    );

    expect(screen.getByTestId("lookup-modal")).toBeTruthy();
  });

  it("uses no modal animation so the backdrop disappears immediately", () => {
    renderWithSafeArea(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[]}
        onClose={jest.fn()}
        onJumpToSentence={jest.fn()}
        onDeleteItem={jest.fn()}
      />,
    );

    const modal = screen.getByTestId("lookup-modal");

    expect(modal.props.animationType).toBe("none");
  });
});
