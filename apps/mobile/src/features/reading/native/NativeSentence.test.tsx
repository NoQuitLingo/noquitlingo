import React from "react";
import { act, create } from "react-test-renderer";
import { describe, expect, it, vi } from "vitest";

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
    Pressable: createHostComponent("Pressable"),
    Text: createHostComponent("Text"),
    View: createHostComponent("View"),
    InteractionManager: {
      runAfterInteractions: (callback: () => void) => {
        const timer = setTimeout(callback, 0);
        return { cancel: () => clearTimeout(timer) };
      },
    },
  };
});

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

import { NativeSentence, getNativeSentenceTokenStyle } from "./NativeSentence";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

const flattenStyle = (style: unknown): Record<string, unknown> => {
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.filter(Boolean));
  }
  return (style || {}) as Record<string, unknown>;
};

describe("getNativeSentenceTokenStyle", () => {
  it("does not shrink collocation token wrappers inside wrapped text rows", () => {
    expect(getNativeSentenceTokenStyle("collocation")).not.toMatchObject({
      flexShrink: 1,
    });
  });

  it("keeps semantic token underlines close while preserving sentence line height", () => {
    const tree = renderTree(
      <NativeSentence text="Focus on clarity." sentenceIndex={0} />,
    );

    const sentence = tree.root.find(
      (instance) => instance.props?.testID === "sentence-0",
    );
    const token = sentence.findAllByType("Text")[0];
    const tokenStyle = flattenStyle(token.props.style);

    expect(tokenStyle.fontSize).toBe(18);
    expect(tokenStyle.lineHeight).toBe(22);
    expect(
      (tokenStyle.lineHeight as number) + (tokenStyle.marginBottom as number),
    ).toBe(34);
  });

  it("commits a token lookup when drag state is stale after background loading", () => {
    vi.useFakeTimers();
    try {
      const onWordPress = vi.fn();
      const onBenchmarkEvent = vi.fn();
      const tree = renderTree(
        <NativeSentence
          text="Focus on clarity."
          sentenceIndex={0}
          onWordPress={onWordPress}
          onBenchmarkEvent={onBenchmarkEvent}
          getScrollTouchState={() => ({
            isScrollActive: true,
            isDragging: true,
            isMomentum: false,
            sinceScrollEndMs: null,
            sinceMomentumEndMs: null,
            sinceLastScrollEventMs: 220,
          })}
        />,
      );

      const token = tree.root.find(
        (instance) => instance.props?.testID === "token-0-focus",
      );

      act(() => {
        token.props.onPressIn({
          nativeEvent: { pageX: 10, pageY: 20 },
          stopPropagation: vi.fn(),
        });
        token.props.onPressOut({
          nativeEvent: { pageX: 11, pageY: 20 },
          stopPropagation: vi.fn(),
        });
      });

      // Flush the deferred fallback commit timer.
      act(() => {
        vi.advanceTimersByTime(100);
      });

      expect(onWordPress).toHaveBeenCalledWith(
        "focus",
        "Focus on clarity.",
        0,
      );
      expect(onBenchmarkEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "tap",
          phase: "press-out-commit",
          dragState: "stale",
          sinceLastScrollEventMs: 220,
        }),
      );
      expect(onBenchmarkEvent).toHaveBeenCalledWith(
        expect.objectContaining({ type: "lookup-handler-start" }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("still cancels a token press during active drag movement", () => {
    const onWordPress = vi.fn();
    const onBenchmarkEvent = vi.fn();
    const tree = renderTree(
      <NativeSentence
        text="Focus on clarity."
        sentenceIndex={0}
        onWordPress={onWordPress}
        onBenchmarkEvent={onBenchmarkEvent}
        getScrollTouchState={() => ({
          isScrollActive: true,
          isDragging: true,
          isMomentum: false,
          sinceScrollEndMs: null,
          sinceMomentumEndMs: null,
          sinceLastScrollEventMs: 40,
        })}
      />,
    );

    const token = tree.root.find(
      (instance) => instance.props?.testID === "token-0-focus",
    );

    act(() => {
      token.props.onPressIn({
        nativeEvent: { pageX: 10, pageY: 20 },
        stopPropagation: vi.fn(),
      });
      token.props.onPressOut({
        nativeEvent: { pageX: 11, pageY: 20 },
        stopPropagation: vi.fn(),
      });
    });

    expect(onWordPress).not.toHaveBeenCalled();
    expect(onBenchmarkEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tap",
        phase: "press-out-cancel",
        cancelReason: "dragging",
        dragState: "active",
      }),
    );
  });

  it("aborts the fallback commit when a scroll signal arrives just after press-out", () => {
    vi.useFakeTimers();
    try {
      const onWordPress = vi.fn();
      const onBenchmarkEvent = vi.fn();
      let touchState = {
        isScrollActive: false,
        isDragging: false,
        isMomentum: false,
        sinceScrollEndMs: null as number | null,
        sinceMomentumEndMs: null as number | null,
        sinceLastScrollEventMs: null as number | null,
      };
      const tree = renderTree(
        <NativeSentence
          text="Focus on clarity."
          sentenceIndex={0}
          onWordPress={onWordPress}
          onBenchmarkEvent={onBenchmarkEvent}
          getScrollTouchState={() => touchState}
        />,
      );

      const token = tree.root.find(
        (instance) => instance.props?.testID === "token-0-focus",
      );

      act(() => {
        token.props.onPressIn({
          nativeEvent: { pageX: 10, pageY: 20 },
          stopPropagation: vi.fn(),
        });
        token.props.onPressOut({
          nativeEvent: { pageX: 12, pageY: 22 },
          stopPropagation: vi.fn(),
        });
      });

      // Scroll signal arrives after press-out — simulates RN dispatching
      // onScrollBeginDrag/onScroll a frame after the press is canceled.
      touchState = {
        isScrollActive: true,
        isDragging: true,
        isMomentum: false,
        sinceScrollEndMs: null,
        sinceMomentumEndMs: null,
        sinceLastScrollEventMs: 5,
      };

      act(() => {
        vi.advanceTimersByTime(100);
      });

      expect(onWordPress).not.toHaveBeenCalled();
      expect(onBenchmarkEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "tap",
          phase: "press-out-cancel",
          cancelReason: "dragging",
        }),
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not commit the follow-up token press after drag cancellation", () => {
    const onWordPress = vi.fn();
    const onBenchmarkEvent = vi.fn();
    const tree = renderTree(
      <NativeSentence
        text="Focus on clarity."
        sentenceIndex={0}
        onWordPress={onWordPress}
        onBenchmarkEvent={onBenchmarkEvent}
        getScrollTouchState={() => ({
          isScrollActive: true,
          isDragging: true,
          isMomentum: false,
          sinceScrollEndMs: null,
          sinceMomentumEndMs: null,
          sinceLastScrollEventMs: 40,
        })}
      />,
    );

    const token = tree.root.find(
      (instance) => instance.props?.testID === "token-0-focus",
    );

    act(() => {
      token.props.onPressIn({
        nativeEvent: { pageX: 10, pageY: 20 },
        stopPropagation: vi.fn(),
      });
      token.props.onPressOut({
        nativeEvent: { pageX: 11, pageY: 20 },
        stopPropagation: vi.fn(),
      });
      token.props.onPress({
        nativeEvent: { pageX: 11, pageY: 20 },
        stopPropagation: vi.fn(),
      });
    });

    expect(onWordPress).not.toHaveBeenCalled();
    expect(onBenchmarkEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "tap",
        phase: "press-out-cancel",
        cancelReason: "dragging",
      }),
    );
    expect(onBenchmarkEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "tap", phase: "commit" }),
    );
  });
});
