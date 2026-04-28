import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  return {
    View: createHostComponent("View"),
    Text: createHostComponent("Text"),
    Pressable: createHostComponent("Pressable"),
    ScrollView: createHostComponent("ScrollView"),
    Modal: createHostComponent("Modal"),
    Dimensions: {
      get: () => ({ width: 390, height: 844 }),
    },
    Animated: {
      View: createHostComponent("AnimatedView"),
      Value: class MockAnimatedValue {
        value: number;

        constructor(initial: number) {
          this.value = initial;
        }

        setValue(next: number) {
          this.value = next;
        }

        stopAnimation(callback?: (value: number) => void) {
          callback?.(this.value);
        }

        interpolate() {
          return this;
        }
      },
      spring: () => ({
        start: (callback?: (result: { finished: boolean }) => void) =>
          callback?.({ finished: true }),
      }),
      timing: () => ({
        start: (callback?: (result: { finished: boolean }) => void) =>
          callback?.({ finished: true }),
      }),
    },
    Easing: {
      out: (value: unknown) => value,
      cubic: "cubic",
    },
    PanResponder: {
      create: (config: any) => ({
        panHandlers: {
          onStartShouldSetResponder: config.onStartShouldSetPanResponder,
          onMoveShouldSetResponder: config.onMoveShouldSetPanResponder,
          onResponderMove: config.onPanResponderMove,
          onResponderRelease: config.onPanResponderRelease,
        },
      }),
    },
  };
});

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }

    originalConsoleError(...args);
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

import { ReadingLookupSheet } from "./ReadingLookupSheet";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

describe("ReadingLookupSheet", () => {
  it("shows lookup rows and emits jump and delete actions", () => {
    const onJumpToSentence = vi.fn();
    const onDeleteItem = vi.fn();

    const tree = renderTree(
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
        onClose={vi.fn()}
        onJumpToSentence={onJumpToSentence}
        onDeleteItem={onDeleteItem}
      />,
    );

    expect(
      tree.root.find((instance) => instance.props.testID === "lookup-row-id:1"),
    ).toBeTruthy();

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "lookup-jump-id:1")
        .props.onPress();
    });

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "lookup-delete-id:1")
        .props.onPress();
    });

    expect(onJumpToSentence).toHaveBeenCalledWith(4);
    expect(onDeleteItem).toHaveBeenCalledWith(
      expect.objectContaining({ key: "id:1" }),
    );
  });

  it("renders a stable empty state when no lookups exist", () => {
    const tree = renderTree(
      <ReadingLookupSheet
        visible={true}
        loadFailed={true}
        items={[]}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    expect(
      tree.root.find(
        (instance) => instance.props.testID === "lookup-empty-state",
      ),
    ).toBeTruthy();
  });

  it("keeps the lookup list in a bounded scroll area with bottom padding", () => {
    const tree = renderTree(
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
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    const scrollView = tree.root.findByType("ScrollView");

    expect(scrollView.props.style).toMatchObject({ flexShrink: 1 });
    expect(scrollView.props.contentContainerStyle).toMatchObject({
      paddingBottom: expect.any(Number),
    });
  });

  it("closes from a downward drag on the visible handle area", () => {
    const onClose = vi.fn();
    const tree = renderTree(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[]}
        onClose={onClose}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    const dragArea = tree.root.find(
      (instance) => instance.props.testID === "lookup-drag-area",
    );

    expect(dragArea.props.onStartShouldSetResponder()).toBe(true);
    expect(dragArea.props.onMoveShouldSetResponder({}, { dy: 24, dx: 2 })).toBe(
      true,
    );
    expect(typeof dragArea.props.onResponderMove).toBe("function");

    act(() => {
      dragArea.props.onResponderMove({}, { dy: 48, dx: 0 });
    });

    act(() => {
      dragArea.props.onResponderRelease({}, { dy: 120, dx: 0, vy: 0.2 });
    });

    const backdrop = tree.root.find(
      (instance) => instance.props.testID === "lookup-backdrop",
    );
    expect(backdrop.props.pointerEvents).toBe("none");
    expect(backdrop.props.style).toMatchObject({
      backgroundColor: "transparent",
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("only mounts the sheet when visible is true", () => {
    const hiddenTree = renderTree(
      <ReadingLookupSheet
        visible={false}
        loadFailed={false}
        items={[]}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    expect(
      hiddenTree.root.findAll(
        (instance) => instance.props.testID === "lookup-modal",
      ),
    ).toHaveLength(0);

    const visibleTree = renderTree(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[]}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    expect(
      visibleTree.root.find(
        (instance) => instance.props.testID === "lookup-modal",
      ),
    ).toBeTruthy();
  });

  it("uses no modal animation so the backdrop disappears immediately", () => {
    const tree = renderTree(
      <ReadingLookupSheet
        visible={true}
        loadFailed={false}
        items={[]}
        onClose={vi.fn()}
        onJumpToSentence={vi.fn()}
        onDeleteItem={vi.fn()}
      />,
    );

    const modal = tree.root.find(
      (instance) => instance.props.testID === "lookup-modal",
    );

    expect(modal.props.animationType).toBe("none");
  });
});
