import React, { act, type ReactNode } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { FlatList } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";

import { ReadingLookupSheet } from "./ReadingLookupSheet";

jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
}));
jest.mock("react-native-gesture-handler", () =>
  require("../../../test/reactNativeGestureHandlerMock"),
);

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

    expect(screen.getByText("Lookups")).toBeTruthy();
    expect(
      screen.queryByText("Collected lookups for this reading."),
    ).toBeNull();
    expect(screen.getByText("clarity")).toBeTruthy();
    expect(screen.getByText("Focus on clarity.")).toBeTruthy();
    expect(
      screen.getByLabelText("Return to clarity in the reading"),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("Remove clarity from lookup history"),
    ).toBeTruthy();
    expect(screen.getByLabelText("Close lookups")).toBeTruthy();

    fireEvent.press(screen.getByTestId("lookup-jump-id:1"));
    fireEvent.press(screen.getByTestId("lookup-delete-id:1"));

    expect(onJumpToSentence).toHaveBeenCalledWith(4, "epub:book:1");
    expect(onDeleteItem).toHaveBeenCalledWith(
      expect.objectContaining({ key: "id:1" }),
    );
  });

  it("renders a stable empty state when no lookups exist", () => {
    const onRetry = jest.fn();
    renderWithSafeArea(
      <ReadingLookupSheet
        visible={true}
        loadFailed={true}
        items={[]}
        onRetry={onRetry}
        onClose={jest.fn()}
        onJumpToSentence={jest.fn()}
        onDeleteItem={jest.fn()}
      />,
    );

    expect(
      screen.getByText("We couldn't load your lookups. Try again."),
    ).toBeTruthy();
    fireEvent.press(screen.getByTestId("lookup-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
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

    const list = view.UNSAFE_getByType(FlatList);

    expect(list.props.style).toMatchObject({ flexShrink: 1 });
    expect(list.props.contentContainerStyle).toMatchObject({
      paddingBottom: expect.any(Number),
    });
  });

  it("keeps a large history virtualized instead of mounting every row", () => {
    const view = renderWithSafeArea(
      <ReadingLookupSheet
        visible
        loadFailed={false}
        items={Array.from({ length: 200 }, (_, index) => ({
          key: `large:${index}`,
          text: `term ${index}`,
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

    const list = view.UNSAFE_getByType(FlatList);
    expect(list.props.data).toHaveLength(200);
    expect(list.props.initialNumToRender).toBeLessThanOrEqual(10);
    expect(list.props.maxToRenderPerBatch).toBeLessThanOrEqual(4);
    expect(screen.getByTestId("lookup-row-large:0")).toBeTruthy();
    expect(screen.queryByTestId("lookup-row-large:199")).toBeNull();
  });

  it("does not reread unchanged rows when only loading chrome changes", () => {
    const readText = jest.fn(() => "clarity");
    const props = {
      visible: true,
      loadFailed: false,
      hasMore: true,
      items: [
        {
          key: "id:1",
          get text() {
            return readText();
          },
          sentence: "Focus on clarity.",
          sentenceIndex: 4,
          sourceId: "epub:book:1",
          createdAt: "2026-04-22T10:00:00.000Z",
          count: 1,
        },
      ],
      onClose: jest.fn(),
      onJumpToSentence: jest.fn(),
      onDeleteItem: jest.fn(),
    };
    const view = renderWithSafeArea(<ReadingLookupSheet {...props} />);
    expect(readText).toHaveBeenCalled();
    readText.mockClear();

    view.rerender(<ReadingLookupSheet {...props} isLoading />);
    expect(readText).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("lookup-load-more").props.accessibilityState.disabled,
    ).toBe(true);

    const onJumpToSentence = jest.fn();
    view.rerender(
      <ReadingLookupSheet {...props} onJumpToSentence={onJumpToSentence} />,
    );
    fireEvent.press(screen.getByTestId("lookup-jump-id:1"));
    expect(onJumpToSentence).toHaveBeenCalledWith(4, "epub:book:1");
    expect(props.onJumpToSentence).not.toHaveBeenCalled();
  });

  it("restores the backdrop on reopening after an immediate close", () => {
    const props = {
      items: [],
      loadFailed: false,
      onClose: jest.fn(),
      onJumpToSentence: jest.fn(),
      onDeleteItem: jest.fn(),
    };
    const view = renderWithSafeArea(<ReadingLookupSheet {...props} visible />);
    fireEvent.press(screen.getByTestId("lookup-backdrop"));
    expect(screen.getByTestId("lookup-backdrop").props.pointerEvents).toBe(
      "none",
    );
    view.rerender(<ReadingLookupSheet {...props} visible={false} />);
    view.rerender(<ReadingLookupSheet {...props} visible />);
    expect(screen.getByTestId("lookup-backdrop").props.pointerEvents).toBe(
      "auto",
    );
  });

  it("loads another history page only when requested", () => {
    const onLoadMore = jest.fn();
    renderWithSafeArea(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        hasMore={true}
        items={[
          {
            key: "id:1",
            id: 1,
            text: "clarity",
            sentence: "Focus on clarity.",
            sentenceIndex: 4,
            sourceId: "epub:book:1",
            createdAt: "2026-04-22T10:00:00.000Z",
            count: 1,
          },
        ]}
        onLoadMore={onLoadMore}
        onClose={jest.fn()}
        onJumpToSentence={jest.fn()}
        onDeleteItem={jest.fn()}
      />,
    );

    expect(onLoadMore).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId("lookup-load-more"));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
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

  it("provides a gesture-handler root inside the native modal", () => {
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

    expect(screen.getByTestId("lookup-gesture-root")).toBeTruthy();
  });

  it("keeps the sheet open after a short downward drag", () => {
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

    const dragArea = screen.getByTestId("lookup-drag-area");
    const gesture = dragArea.props.gesture as {
      __handlers: {
        onStart?: () => void;
        onUpdate: (event: { translationY: number }) => void;
        onEnd: (event: { translationY: number; velocityY: number }) => void;
        onFinalize?: () => void;
      };
    };

    act(() => {
      gesture.__handlers.onStart?.();
      gesture.__handlers.onUpdate({ translationY: 40 });
      gesture.__handlers.onEnd({ translationY: 40, velocityY: 100 });
      gesture.__handlers.onFinalize?.();
    });

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId("lookup-modal")).toBeTruthy();
  });

  it("closes once after a downward drag crosses the threshold", () => {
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

    const dragArea = screen.getByTestId("lookup-drag-area");
    const gesture = dragArea.props.gesture as {
      __handlers: {
        onStart?: () => void;
        onUpdate: (event: { translationY: number }) => void;
        onEnd: (event: { translationY: number; velocityY: number }) => void;
      };
    };

    act(() => {
      gesture.__handlers.onStart?.();
      gesture.__handlers.onUpdate({ translationY: 120 });
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      gesture.__handlers.onEnd({ translationY: 120, velocityY: 0 });
    });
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

  it("uses no modal animation so the backdrop disappears immediately", () => {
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

    const modal = screen.getByTestId("lookup-modal");

    expect(modal.props.animationType).toBe("none");
  });
});
