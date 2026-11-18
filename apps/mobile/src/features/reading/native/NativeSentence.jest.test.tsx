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
  it("keeps source indentation as inert first-line layout during lightweight rendering", () => {
    render(
      <NativeSentence
        text="A clear view."
        sentenceIndex={0}
        firstLineIndentEm={2}
        textAlign="justify"
        lightweight
      />,
    );
    const indent = screen.getByTestId("native-first-line-indent-0", {
      includeHiddenElements: true,
    });
    expect(indent.props.accessible).toBe(false);
    expect(indent.props.pointerEvents).toBe("none");
    expect(flattenStyle(indent.props.style).height).toBe(1);
    expect(
      flattenStyle(screen.getByTestId("native-token-row-0").props.style)
        .justifyContent,
    ).toBe("flex-start");
    expect(screen.getByText("clear").props.children).toBe("clear");
  });

  it.each([false, true])(
    "does not flash word backgrounds or change text hosts on press (emphasized: %s)",
    (emphasized) => {
      render(
        <NativeSentence
          text="A clear clear view."
          sentenceIndex={0}
          studyWordSet={emphasized ? new Set(["clear"]) : undefined}
          emphasizedStudyWordSet={emphasized ? new Set(["clear"]) : undefined}
          onWordPress={jest.fn()}
        />,
      );
      const [first, second] = screen.getAllByTestId("token-0-clear");
      const original = flattenStyle(first.props.style);
      fireEvent(first, "pressIn", touchEvent(10, 20));
      expect(screen.getAllByTestId("token-0-clear")[0]).toBe(first);
      expect(flattenStyle(first.props.style).backgroundColor).toBe(
        original.backgroundColor,
      );
      expect(flattenStyle(second.props.style).backgroundColor).toBe(
        original.backgroundColor,
      );
      expect(flattenStyle(first.props.style)).toMatchObject({
        fontSize: original.fontSize,
        lineHeight: original.lineHeight,
        paddingHorizontal: original.paddingHorizontal,
      });
      fireEvent(first, "pressOut", touchEvent(10, 35));
      expect(flattenStyle(first.props.style).backgroundColor).toBe(
        original.backgroundColor,
      );
    },
  );

  it.each([false, true])(
    "does not flash a phrase or its spaces on press (detected collocation: %s)",
    (detectedCollocation) => {
      render(
        <NativeSentence
          text="It is a big deal."
          sentenceIndex={0}
          studyPhraseSet={
            detectedCollocation ? undefined : new Set(["big deal"])
          }
          collocations={
            detectedCollocation
              ? [
                  {
                    text: "big deal",
                    key_word: "deal",
                    start_word_idx: 3,
                    end_word_idx: 4,
                  },
                ]
              : undefined
          }
          onWordPress={jest.fn()}
        />,
      );
      const phrase = screen.getAllByTestId("token-0-big deal");
      const before = phrase.map((node) => flattenStyle(node.props.style));
      fireEvent(phrase[0], "pressIn", touchEvent(10, 20));
      phrase.forEach((node, index) => {
        expect(screen.getAllByTestId("token-0-big deal")[index]).toBe(node);
        expect(flattenStyle(node.props.style).backgroundColor).toBe(
          before[index].backgroundColor,
        );
      });
      fireEvent(phrase[0], "pressOut", touchEvent(10, 35));
      phrase.forEach((node, index) =>
        expect(flattenStyle(node.props.style).backgroundColor).toBe(
          before[index].backgroundColor,
        ),
      );
    },
  );

  it.each(["clear", "big deal"])(
    "keeps %s backgrounds unchanged during a held-finger drag without opening lookup",
    (lookupText) => {
      jest.useFakeTimers();
      try {
        const onWordPress = jest.fn();
        render(
          <NativeSentence
            text="A clear view is a big deal."
            sentenceIndex={0}
            studyPhraseSet={new Set(["big deal"])}
            onWordPress={onWordPress}
          />,
        );
        const tokens = screen.getAllByTestId(`token-0-${lookupText}`);
        const backgrounds = tokens.map(
          (token) => flattenStyle(token.props.style).backgroundColor,
        );
        fireEvent(tokens[0], "pressIn", touchEvent(10, 20));
        fireEvent(tokens[0], "touchMove", touchEvent(11, 22));
        tokens.forEach((token, index) => {
          expect(flattenStyle(token.props.style).backgroundColor).toBe(
            backgrounds[index],
          );
        });

        fireEvent(tokens[0], "touchMove", touchEvent(10, 35));
        tokens.forEach((token, index) => {
          expect(screen.getAllByTestId(`token-0-${lookupText}`)[index]).toBe(
            token,
          );
          expect(flattenStyle(token.props.style).backgroundColor).toBe(
            backgrounds[index],
          );
        });

        // Returning to the starting point must not turn the drag into a tap.
        fireEvent(tokens[0], "touchMove", touchEvent(10, 20));
        fireEvent(tokens[0], "pressOut", touchEvent(10, 20));
        fireEvent.press(tokens[0]);
        act(() => jest.advanceTimersByTime(100));
        expect(onWordPress).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it.each([false, true])(
    "cancels lookup when native scrolling cancels the touch (press-out first: %s)",
    (pressOutFirst) => {
      jest.useFakeTimers();
      try {
        const onWordPress = jest.fn();
        render(
          <NativeSentence
            text="A clear view."
            sentenceIndex={0}
            onWordPress={onWordPress}
          />,
        );
        const token = screen.getByTestId("token-0-clear");
        const background = flattenStyle(token.props.style).backgroundColor;
        fireEvent(token, "pressIn", touchEvent(10, 20));
        if (pressOutFirst) {
          fireEvent(token, "pressOut", touchEvent(10, 20));
        }
        fireEvent(token, "touchCancel", touchEvent(10, 20));
        expect(flattenStyle(token.props.style).backgroundColor).toBe(
          background,
        );
        if (!pressOutFirst) {
          fireEvent(token, "pressOut", touchEvent(10, 20));
        }
        fireEvent.press(token);
        act(() => jest.advanceTimersByTime(100));
        expect(onWordPress).not.toHaveBeenCalled();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it("keeps CJK border highlights in the flex-safe token row", () => {
    const text =
      "这也是全世界国际企业欲进军亚洲时，选择在新加坡成立第一家海外公司的关键因素；拜此之赐，也顺便化解了当地的失业浪潮。";

    render(
      <NativeSentence
        text={text}
        sentenceIndex={0}
        studyWordSet={new Set(["拜此之赐"])}
      />,
    );

    expect(screen.getByTestId("native-token-row-0")).toBeTruthy();
    expect(screen.queryByTestId("native-inline-flow-0")).toBeNull();

    const studiedFragments = [
      screen.getByText("拜此"),
      screen.getByText("之赐"),
    ];
    studiedFragments.forEach((fragment) => {
      expect(flattenStyle(fragment.props.style)).toMatchObject({
        borderBottomWidth: 1.5,
        lineHeight: 22,
      });
    });
  });

  it("does not open lookup when pressing Han text", () => {
    const onWordPress = jest.fn();

    render(
      <NativeSentence
        text="甲，乙丙，丁"
        sentenceIndex={0}
        onWordPress={onWordPress}
      />,
    );

    fireEvent.press(screen.getByText("乙丙"));

    expect(onWordPress).not.toHaveBeenCalled();
  });

  it("queries only the Latin run when it is adjacent to Han text", () => {
    const text = "使用ChatGPT生成";
    const onWordPress = jest.fn();

    render(
      <NativeSentence
        text={text}
        sentenceIndex={0}
        onWordPress={onWordPress}
      />,
    );

    fireEvent.press(screen.getByText("ChatGPT"));

    expect(onWordPress).toHaveBeenCalledWith("ChatGPT", text, 0, undefined);
  });

  it.each(["US", "us", "A", "a"])(
    "preserves the visible %s dictionary query separately from learning keys",
    (word) => {
      const onWordPress = jest.fn();
      render(
        <NativeSentence
          text={word}
          sentenceIndex={0}
          onWordPress={onWordPress}
        />,
      );
      fireEvent.press(screen.getByText(word));
      expect(onWordPress).toHaveBeenCalledWith(word, word, 0, undefined);
    },
  );

  it("preserves the surface of a phrase without changing its normalized highlight", () => {
    const text = "A Big Deal.";
    const onWordPress = jest.fn();
    render(
      <NativeSentence
        text={text}
        sentenceIndex={0}
        studyPhraseSet={new Set(["big deal"])}
        onWordPress={onWordPress}
      />,
    );
    fireEvent.press(screen.getByText("Deal"));
    expect(onWordPress).toHaveBeenCalledWith("Big Deal", text, 0, undefined);
  });

  it("queries only visible highlights in highlighted lookup scope", () => {
    const text = "This opaque rule was a big deal.";
    const onWordPress = jest.fn();

    render(
      <NativeSentence
        text={text}
        sentenceIndex={0}
        interactiveLookupScope="highlighted"
        studyWordSet={new Set(["opaque"])}
        collocations={[
          {
            text: "big deal",
            key_word: "deal",
            start_word_idx: 5,
            end_word_idx: 6,
          },
        ]}
        onWordPress={onWordPress}
      />,
    );

    expect(screen.queryByTestId("token-0-this")).toBeNull();
    fireEvent.press(screen.getByText("This"));
    expect(onWordPress).not.toHaveBeenCalled();

    fireEvent.press(screen.getByTestId("token-0-opaque"));
    fireEvent.press(screen.getAllByTestId("token-0-big deal")[0]);

    expect(onWordPress).toHaveBeenNthCalledWith(
      1,
      "opaque",
      text,
      0,
      undefined,
    );
    expect(onWordPress).toHaveBeenNthCalledWith(2, "big deal", text, 0, "deal");
  });

  it("uses plain text for highlighted-only sentences without visible lookups", () => {
    const text = "Ordinary review prose stays non-interactive.";

    render(
      <NativeSentence
        text={text}
        sentenceIndex={4}
        interactiveLookupScope="highlighted"
      />,
    );

    expect(screen.getByText(text)).toBeTruthy();
    expect(screen.getByTestId("native-review-plain-flow-4")).toBeTruthy();
    expect(screen.queryByTestId("native-token-row-4")).toBeNull();
  });

  it("keeps a hydrated review token tree through lightweight passes", () => {
    const text = "An ordinary sentence becomes a big deal.";
    const { rerender } = render(
      <NativeSentence
        text={text}
        sentenceIndex={5}
        interactiveLookupScope="highlighted"
      />,
    );

    expect(screen.getByTestId("native-review-plain-flow-5")).toBeTruthy();

    rerender(
      <NativeSentence
        text={text}
        sentenceIndex={5}
        interactiveLookupScope="highlighted"
        collocations={[
          {
            text: "big deal",
            key_word: "deal",
            start_word_idx: 5,
            end_word_idx: 6,
          },
        ]}
      />,
    );

    expect(screen.queryByTestId("native-review-plain-flow-5")).toBeNull();
    expect(screen.getByTestId("native-token-row-5")).toBeTruthy();
    expect(screen.getAllByTestId("token-5-big deal")).toHaveLength(3);

    rerender(
      <NativeSentence
        text={text}
        sentenceIndex={5}
        interactiveLookupScope="highlighted"
        lightweight
      />,
    );

    expect(screen.queryByTestId("native-review-plain-flow-5")).toBeNull();
    expect(screen.getByTestId("native-token-row-5")).toBeTruthy();
    expect(screen.getByText("An")).toBeTruthy();
  });

  it("queries the Latin word inside a decorated mixed-script phrase", () => {
    const text = "使用 ChatGPT 生成";
    const onWordPress = jest.fn();

    render(
      <NativeSentence
        text={text}
        sentenceIndex={0}
        studyPhraseSet={new Set(["使用 ChatGPT 生成"])}
        onWordPress={onWordPress}
      />,
    );

    fireEvent.press(screen.getByText("ChatGPT"));

    expect(onWordPress).toHaveBeenCalledWith("ChatGPT", text, 0, undefined);
  });

  it("falls back to the Latin token when a late lookup target contains Han", () => {
    const onWordPress = jest.fn();

    render(
      <NativeSentence
        text="ChatGPT works."
        sentenceIndex={0}
        resolveLookupText={() => "ChatGPT 中文"}
        onWordPress={onWordPress}
      />,
    );

    fireEvent.press(screen.getByTestId("token-0-chatgpt"));

    expect(onWordPress).toHaveBeenCalledWith(
      "ChatGPT",
      "ChatGPT works.",
      0,
      undefined,
    );
  });

  it("keeps punctuation inside a pure-Latin collocation lookup", () => {
    const text = "rock & roll";
    const onWordPress = jest.fn();

    render(
      <NativeSentence
        text={text}
        sentenceIndex={0}
        collocations={[
          {
            text,
            key_word: "roll",
            start_word_idx: 0,
            end_word_idx: 1,
          },
        ]}
        onWordPress={onWordPress}
      />,
    );

    fireEvent.press(screen.getByText("rock"));

    expect(onWordPress).toHaveBeenCalledWith("rock & roll", text, 0, "roll");
  });

  it("does not make an unsplit foreign-script suffix part of a Latin target", () => {
    const onWordPress = jest.fn();

    render(
      <NativeSentence
        text="ChatGPTРусский"
        sentenceIndex={0}
        onWordPress={onWordPress}
      />,
    );

    fireEvent.press(screen.getByText("ChatGPTРусский"));

    expect(onWordPress).not.toHaveBeenCalled();
  });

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

  it("commits a token lookup when a stale drag predates the press", () => {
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
            sinceDragStartMs: 500,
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
        "Focus",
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

  it("cancels a lag-delayed drag when its scroll signal looks stale", () => {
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
        sinceDragStartMs: null as number | null,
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
      act(() => {
        jest.advanceTimersByTime(400);
      });
      touchState = {
        isScrollActive: true,
        isDragging: true,
        isMomentum: false,
        sinceScrollEndMs: null,
        sinceMomentumEndMs: null,
        sinceLastScrollEventMs: 200,
        sinceDragStartMs: 350,
      };
      fireEvent(token, "pressOut", touchEvent(11, 20));
      act(() => {
        jest.advanceTimersByTime(100);
      });

      expect(onWordPress).not.toHaveBeenCalled();
      expect(onBenchmarkEvent).toHaveBeenCalledWith(
        expect.objectContaining({
          type: "tap",
          phase: "press-out-cancel",
          dragState: "stale",
          cancelReason: "dragging",
          sinceLastScrollEventMs: 200,
        }),
      );
      expect(onBenchmarkEvent).not.toHaveBeenCalledWith(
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
