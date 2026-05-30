import React, { act, type ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { BottomSheetModal, BottomSheetScrollView } from "@gorhom/bottom-sheet";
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

    const scrollView = view.UNSAFE_getByType(BottomSheetScrollView);

    expect(scrollView.props.style).toMatchObject({ flex: 1 });
    expect(scrollView.props.contentContainerStyle).toMatchObject({
      paddingBottom: expect.any(Number),
    });
  });

  it("closes from the backdrop and exposes a drag handle", () => {
    const onClose = jest.fn();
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

    expect(screen.getByTestId("lookup-drag-area")).toBeTruthy();
    expect(screen.getByTestId("lookup-drag-handle")).toBeTruthy();

    fireEvent.press(screen.getByTestId("lookup-backdrop"));

    expect(onClose).toHaveBeenCalledTimes(1);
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

  it("uses a pan-down-close bottom sheet", () => {
    const view = renderWithSafeArea(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[]}
        onClose={jest.fn()}
        onJumpToSentence={jest.fn()}
        onDeleteItem={jest.fn()}
      />,
    );

    const modal = view.UNSAFE_getByType(BottomSheetModal);

    expect(modal.props.enablePanDownToClose).toBe(true);
    expect(modal.props.snapPoints).toEqual([expect.any(Number)]);
  });
});
