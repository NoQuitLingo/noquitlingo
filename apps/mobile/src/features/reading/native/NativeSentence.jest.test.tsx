import React, { act } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { NativeSentence } from "./NativeSentence";

const flattenStyle = (style: unknown): Record<string, unknown> => {
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.filter(Boolean).map(flattenStyle));
  }
  return (style || {}) as Record<string, unknown>;
};

const touchEvent = (pageX: number, pageY: number) => ({
  nativeEvent: { pageX, pageY },
  stopPropagation: jest.fn(),
});

describe("NativeSentence", () => {
  it("keeps semantic token underlines close while preserving sentence line height", () => {
    render(<NativeSentence text="Focus on clarity." sentenceIndex={0} />);

    const tokenStyle = flattenStyle(
      screen.getByTestId("token-0-focus").props.style,
    );

    expect(tokenStyle.fontSize).toBe(18);
    expect(tokenStyle.lineHeight).toBe(22);
    expect(
      (tokenStyle.lineHeight as number) + (tokenStyle.marginBottom as number),
    ).toBe(34);
  });

  it("renders EPUB superscripts and hard breaks without losing lookup", () => {
    const onWordPress = jest.fn();
    render(
      <NativeSentence
        text="Area is x2 then."
        sentenceIndex={0}
        inlineSpans={[
          { kind: "superscript", start: 9, end: 10 },
          { kind: "hard_break", start: 10, end: 11 },
        ]}
        onWordPress={onWordPress}
      />,
    );

    const x2Tokens = screen.getAllByTestId("token-0-x2");
    const superscript = x2Tokens.find((token) => token.props.children === "2");
    expect(superscript).toBeDefined();
    expect(flattenStyle(superscript?.props.style)).toMatchObject({
      fontSize: 12,
      lineHeight: 18,
    });
    expect(screen.getByTestId("hard-break-0-10")).toBeTruthy();

    fireEvent.press(superscript!);
    expect(onWordPress).toHaveBeenCalledWith(
      "x2",
      "Area is x2 then.",
      0,
      undefined,
    );
  });

  it("commits a token lookup when drag state is stale after background loading", () => {
    jest.useFakeTimers();
    try {
      const onWordPress = jest.fn();
      const onBenchmarkEvent = jest.fn();
      render(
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

      const token = screen.getByTestId("token-0-focus");
      fireEvent(token, "pressIn", touchEvent(10, 20));
      fireEvent(token, "pressOut", touchEvent(11, 20));
      act(() => {
        jest.advanceTimersByTime(100);
      });

      expect(onWordPress).toHaveBeenCalledWith(
        "focus",
        "Focus on clarity.",
        0,
        undefined,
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
      jest.useRealTimers();
    }
  });

  it("cancels a token lookup for a quick micro-drag without scroll signals", () => {
    jest.useFakeTimers();
    try {
      const onWordPress = jest.fn();
      const onBenchmarkEvent = jest.fn();
      render(
        <NativeSentence
          text="Focus on clarity."
          sentenceIndex={0}
          onWordPress={onWordPress}
          onBenchmarkEvent={onBenchmarkEvent}
          getScrollTouchState={() => ({
            isScrollActive: false,
            isDragging: false,
            isMomentum: false,
            sinceScrollEndMs: null,
            sinceMomentumEndMs: null,
            sinceLastScrollEventMs: null,
          })}
        />,
      );

      const token = screen.getByTestId("token-0-focus");
      fireEvent(token, "pressIn", touchEvent(10, 20));
      fireEvent(token, "pressOut", touchEvent(10, 29));
      act(() => {
        jest.advanceTimersByTime(100);
      });

      expect(onWordPress).not.toHaveBeenCalled();
      expect(onBenchmarkEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "tap",
          phase: "press-out-cancel",
          cancelReason: "moved",
          movePx: 9,
        }),
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it("still cancels a token press during active drag movement", () => {
    const onWordPress = jest.fn();
    const onBenchmarkEvent = jest.fn();
    render(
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

    const token = screen.getByTestId("token-0-focus");
    fireEvent(token, "pressIn", touchEvent(10, 20));
    fireEvent(token, "pressOut", touchEvent(11, 20));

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
    jest.useFakeTimers();
    try {
      const onWordPress = jest.fn();
      const onBenchmarkEvent = jest.fn();
      let touchState = {
        isScrollActive: false,
        isDragging: false,
        isMomentum: false,
        sinceScrollEndMs: null as number | null,
        sinceMomentumEndMs: null as number | null,
        sinceLastScrollEventMs: null as number | null,
      };
      render(
        <NativeSentence
          text="Focus on clarity."
          sentenceIndex={0}
          onWordPress={onWordPress}
          onBenchmarkEvent={onBenchmarkEvent}
          getScrollTouchState={() => touchState}
        />,
      );

      const token = screen.getByTestId("token-0-focus");
      fireEvent(token, "pressIn", touchEvent(10, 20));
      fireEvent(token, "pressOut", touchEvent(12, 22));

      touchState = {
        isScrollActive: true,
        isDragging: true,
        isMomentum: false,
        sinceScrollEndMs: null,
        sinceMomentumEndMs: null,
        sinceLastScrollEventMs: 5,
      };
      act(() => {
        jest.advanceTimersByTime(100);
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
      jest.useRealTimers();
    }
  });

  it("does not let onPress bypass delayed scroll cancellation", () => {
    jest.useFakeTimers();
    try {
      const onWordPress = jest.fn();
      const onBenchmarkEvent = jest.fn();
      let touchState = {
        isScrollActive: false,
        isDragging: false,
        isMomentum: false,
        sinceScrollEndMs: null as number | null,
        sinceMomentumEndMs: null as number | null,
        sinceLastScrollEventMs: null as number | null,
      };
      render(
        <NativeSentence
          text="Focus on clarity."
          sentenceIndex={0}
          onWordPress={onWordPress}
          onBenchmarkEvent={onBenchmarkEvent}
          getScrollTouchState={() => touchState}
        />,
      );

      const token = screen.getByTestId("token-0-focus");
      fireEvent(token, "pressIn", touchEvent(10, 20));
      fireEvent(token, "pressOut", touchEvent(12, 22));
      fireEvent.press(token);

      expect(onWordPress).not.toHaveBeenCalled();

      touchState = {
        isScrollActive: true,
        isDragging: true,
        isMomentum: false,
        sinceScrollEndMs: null,
        sinceMomentumEndMs: null,
        sinceLastScrollEventMs: 5,
      };
      act(() => {
        jest.advanceTimersByTime(100);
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
      jest.useRealTimers();
    }
  });

  it("does not commit direct onPress while token touch is still pending", () => {
    const onWordPress = jest.fn();
    const onBenchmarkEvent = jest.fn();
    render(
      <NativeSentence
        text="Focus on clarity."
        sentenceIndex={0}
        onWordPress={onWordPress}
        onBenchmarkEvent={onBenchmarkEvent}
        getScrollTouchState={() => ({
          isScrollActive: false,
          isDragging: false,
          isMomentum: false,
          sinceScrollEndMs: null,
          sinceMomentumEndMs: null,
          sinceLastScrollEventMs: null,
        })}
      />,
    );

    const token = screen.getByTestId("token-0-focus");
    fireEvent(token, "pressIn", touchEvent(10, 20));
    fireEvent.press(token);

    expect(onWordPress).not.toHaveBeenCalled();
    expect(onBenchmarkEvent).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: "tap", phase: "commit" }),
    );
  });

  it("does not commit the follow-up token press after drag cancellation", () => {
    const onWordPress = jest.fn();
    const onBenchmarkEvent = jest.fn();
    render(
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

    const token = screen.getByTestId("token-0-focus");
    fireEvent(token, "pressIn", touchEvent(10, 20));
    fireEvent(token, "pressOut", touchEvent(11, 20));
    fireEvent.press(token);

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
