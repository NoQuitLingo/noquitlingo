import React, { act } from "react";
import { Image } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import {
  createReadingWordWise,
  ReadingWordWiseContext,
} from "@noquitlingo/shared";

import { NativeImageBlock } from "./NativeImageBlock";
import { NativeParagraphBlock } from "./NativeParagraphBlock";
import type { NativeImageNode, NativeParagraphNode } from "./types";

const flattenStyle = (style: unknown): Record<string, unknown> => {
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.filter(Boolean).map(flattenStyle));
  }
  return (style || {}) as Record<string, unknown>;
};

const paragraphNode: NativeParagraphNode = {
  kind: "paragraph",
  nodeId: "paragraph:1",
  blockIndex: 1,
  sentenceStartIndex: 4,
  sentenceEndIndex: 5,
  sentences: ["Focus on clarity.", "Big deal thinking matters."],
};

const imageNode: NativeImageNode = {
  kind: "image",
  nodeId: "image:2",
  blockIndex: 2,
  imagePath: "images/cover.jpg",
  alt: "Cover",
  caption: "Caption",
};

describe("NativeParagraphBlock", () => {
  it("uses one bounded quotation inset while preserving source sentences", () => {
    render(
      <NativeParagraphBlock
        node={{ ...paragraphNode, semanticRole: "blockquote" }}
      />,
    );
    const style = flattenStyle(
      screen.getByTestId(`${paragraphNode.nodeId}:paragraph`).props.style,
    );
    expect(style).toMatchObject({
      borderStartWidth: 2,
      marginHorizontal: 20,
      paddingHorizontal: 0,
      paddingStart: 12,
    });
    expect(
      screen.getAllByTestId(/^sentence-/).map((node) => node.props.testID),
    ).toEqual(["sentence-4", "sentence-5"]);
  });

  it("keeps paragraph flow with an idle WordWise controller and reports sentence layout", () => {
    const onSentenceLayout = jest.fn();
    const wordWise = createReadingWordWise(jest.fn());

    render(
      <ReadingWordWiseContext.Provider value={wordWise}>
        <NativeParagraphBlock
          node={paragraphNode}
          showHighlights={true}
          getCollocations={() => []}
          onSentenceLayout={onSentenceLayout}
          onWordPress={jest.fn()}
        />
      </ReadingWordWiseContext.Provider>,
    );

    expect(
      screen.getAllByTestId(/^sentence-/).map((node) => node.props.testID),
    ).toEqual(["sentence-4", "sentence-5"]);
    expect(screen.getByTestId("sentence-4").props.style).toEqual({
      marginBottom: 0,
    });
    expect(screen.getByTestId("sentence-5").props.style).toEqual({
      marginBottom: 18,
    });

    fireEvent(screen.getByTestId("sentence-4"), "layout", {
      nativeEvent: { layout: { y: 32, height: 48 } },
    });

    expect(onSentenceLayout).toHaveBeenCalledWith(4, 32, 48);
  });

  it("flows sentences in one wrapping row while preserving lookup and measured anchors", () => {
    const node = {
      ...paragraphNode,
      sentences: ["“Good.", "Pay her first.", "I’ll chip in.”"],
      sentenceEndIndex: 6,
      flowSeparators: [" ", " ", ""],
      firstLineIndentEm: 1,
    } satisfies NativeParagraphNode;
    const wordWise = createReadingWordWise(jest.fn());
    const onWordPress = jest.fn();
    const onSentenceLayout = jest.fn();
    render(
      <ReadingWordWiseContext.Provider value={wordWise}>
        <NativeParagraphBlock
          node={node}
          onWordPress={onWordPress}
          onSentenceLayout={onSentenceLayout}
        />
      </ReadingWordWiseContext.Provider>,
    );

    const paragraph = screen.getByTestId(`${node.nodeId}:paragraph`);
    expect(flattenStyle(paragraph.props.style)).toMatchObject({
      flexDirection: "row",
      flexWrap: "wrap",
    });
    expect(screen.queryAllByTestId(/^native-token-row-/)).toHaveLength(0);
    expect(
      screen.getAllByTestId(/^native-first-line-indent-/, {
        includeHiddenElements: true,
      }),
    ).toHaveLength(1);

    const layout = (y: number) => ({
      nativeEvent: { layout: { y, height: 22 } },
    });
    fireEvent(screen.getByTestId("token-4-good"), "layout", layout(6));
    fireEvent(screen.getByTestId("token-5-pay"), "layout", layout(6));
    fireEvent(screen.getByTestId("token-5-first"), "layout", layout(40));
    expect(onSentenceLayout.mock.calls).toEqual([
      [4, 6, expect.any(Number)],
      [5, 6, expect.any(Number)],
    ]);
    const [[, , singleLineHeight], [, , wrappedHeight]] =
      onSentenceLayout.mock.calls;
    expect(wrappedHeight - singleLineHeight).toBe(34);

    const chip = screen.getByTestId("token-6-chip");
    const touch = (pageY: number) => ({ nativeEvent: { pageX: 10, pageY } });
    fireEvent(chip, "pressIn", touch(20));
    fireEvent(chip, "touchMove", touch(35));
    fireEvent(chip, "pressOut", touch(20));
    fireEvent.press(chip);
    expect(onWordPress).not.toHaveBeenCalled();

    jest.useFakeTimers();
    try {
      fireEvent(chip, "pressIn", touch(20));
      fireEvent(chip, "pressOut", touch(20));
      fireEvent.press(chip);
      act(() => jest.advanceTimersByTime(100));
      expect(onWordPress).toHaveBeenCalledWith(
        "chip",
        node.sentences[2],
        6,
        undefined,
      );
    } finally {
      jest.useRealTimers();
    }

    const pay = screen.getByTestId("token-5-pay");
    const payStyle = flattenStyle(pay.props.style);
    act(() => wordWise.reveal("pay", node.sentences[1]));
    const hintLayer = `wordwise-hints-${node.nodeId}`;
    expect(screen.getByTestId(hintLayer)).toBeVisible();
    expect(screen.queryAllByTestId(/^native-token-row-/)).toHaveLength(0);
    expect(screen.getByTestId("token-5-pay")).toBe(pay);
    expect(flattenStyle(pay.props.style)).toEqual(payStyle);
    act(() => wordWise.dismiss("pay"));
    expect(screen.queryByTestId(hintLayer)).toBeNull();
    expect(screen.getByTestId("token-5-pay")).toBe(pay);
  });

  it("adds a prose gap only after the final source paragraph chunk", () => {
    const { rerender } = render(
      <NativeParagraphBlock
        node={{
          ...paragraphNode,
          paragraphChunkIndex: 0,
          paragraphChunkCount: 2,
        }}
      />,
    );

    expect(screen.getByTestId("sentence-5").props.style).toEqual({
      marginBottom: 0,
    });

    rerender(
      <NativeParagraphBlock
        node={{
          ...paragraphNode,
          paragraphChunkIndex: 1,
          paragraphChunkCount: 2,
          sentenceStartIndex: 6,
          sentenceEndIndex: 6,
          sentences: ["The source paragraph ends here."],
        }}
      />,
    );

    expect(screen.getByTestId("sentence-6").props.style).toEqual({
      marginBottom: 18,
    });
  });

  it("renders an ordered marker only on the first virtualized chunk", () => {
    const { rerender } = render(
      <NativeParagraphBlock
        node={{
          ...paragraphNode,
          listKind: "ordered",
          listLevel: 1,
          listIndex: 3,
          paragraphChunkIndex: 0,
          paragraphChunkCount: 2,
        }}
        onSentenceLayout={jest.fn()}
        onWordPress={jest.fn()}
      />,
    );

    expect(screen.getByText("3.")).toBeVisible();
    expect(screen.getByTestId("sentence-4").props.style).toEqual({
      marginBottom: 4,
    });

    rerender(
      <NativeParagraphBlock
        node={{
          ...paragraphNode,
          listKind: "ordered",
          listLevel: 1,
          listIndex: 3,
          paragraphChunkIndex: 1,
          paragraphChunkCount: 2,
        }}
        onSentenceLayout={jest.fn()}
        onWordPress={jest.fn()}
      />,
    );

    expect(screen.queryByText("3.")).toBeNull();
  });

  it("emits the selected word together with its source sentence", () => {
    const onWordPress = jest.fn();
    render(
      <NativeParagraphBlock
        node={paragraphNode}
        showHighlights={true}
        getCollocations={() => []}
        onSentenceLayout={jest.fn()}
        onWordPress={onWordPress}
        studyWordSet={new Set(["focus"])}
      />,
    );

    fireEvent.press(screen.getByTestId("token-4-focus"));

    expect(onWordPress).toHaveBeenCalledWith(
      "Focus",
      "Focus on clarity.",
      4,
      undefined,
    );
  });

  it("looks up the visible studied phrase when it overlaps a detected collocation", () => {
    const sentence = "The possibility shined like a beacon for the future.";
    const onWordPress = jest.fn();

    render(
      <NativeParagraphBlock
        node={{
          ...paragraphNode,
          sentenceEndIndex: 4,
          sentences: [sentence],
        }}
        showHighlights={true}
        getCollocations={() => [
          {
            text: "shined like a beacon",
            key_word: "beacon",
            start_word_idx: 2,
            end_word_idx: 5,
          },
        ]}
        onSentenceLayout={jest.fn()}
        onWordPress={onWordPress}
        studyPhraseSet={new Set(["a beacon for"])}
      />,
    );

    const visibleBeacon = screen
      .getAllByTestId("token-4-a beacon for")
      .find((token) => token.props.children === "beacon");
    expect(visibleBeacon).toBeDefined();

    fireEvent.press(visibleBeacon!);

    expect(onWordPress).toHaveBeenCalledWith(
      "a beacon for",
      sentence,
      4,
      undefined,
    );
  });

  it("keeps an explicit studied-word target when it suppresses a collocation", () => {
    const sentence = "The possibility shined like a beacon for the future.";
    const onWordPress = jest.fn();

    render(
      <NativeParagraphBlock
        node={{
          ...paragraphNode,
          sentenceEndIndex: 4,
          sentences: [sentence],
        }}
        showHighlights={true}
        getCollocations={() => [
          {
            text: "shined like a beacon",
            key_word: "beacon",
            start_word_idx: 2,
            end_word_idx: 5,
          },
        ]}
        onSentenceLayout={jest.fn()}
        onWordPress={onWordPress}
        studyWordSet={new Set(["beacon"])}
      />,
    );

    fireEvent.press(screen.getByTestId("token-4-beacon"));

    expect(onWordPress).toHaveBeenCalledWith("beacon", sentence, 4, undefined);
  });

  it("resolves a collocation that arrives after the base word renders", () => {
    let collocationsLoaded = false;
    const onWordPress = jest.fn();

    render(
      <NativeParagraphBlock
        node={{
          ...paragraphNode,
          sentenceEndIndex: 4,
          sentences: ["Focus on clarity."],
        }}
        showHighlights={true}
        getCollocations={() =>
          collocationsLoaded
            ? [
                {
                  text: "focus on",
                  key_word: "focus",
                  start_word_idx: 0,
                  end_word_idx: 1,
                },
              ]
            : []
        }
        onSentenceLayout={jest.fn()}
        onWordPress={onWordPress}
      />,
    );

    collocationsLoaded = true;
    fireEvent.press(screen.getByTestId("token-4-focus"));

    expect(onWordPress).toHaveBeenCalledWith(
      "Focus on",
      "Focus on clarity.",
      4,
      undefined,
    );
  });

  it("shares vocabulary preparation between newly mounted paragraph instances", () => {
    const knownWords = new Set([" FOCUS ON "]);
    const scan = jest.spyOn(knownWords, "forEach");
    render(
      <>
        {Array.from({ length: 4 }, (_, index) => (
          <NativeParagraphBlock
            key={index}
            node={{
              ...paragraphNode,
              nodeId: `paragraph:${index}`,
              sentenceStartIndex: index,
              sentenceEndIndex: index,
              sentences: ["Focus on clarity."],
            }}
            knownWords={knownWords}
            getCollocations={() => []}
          />
        ))}
      </>,
    );
    // One late-lookup preparation plus one separate token-decoration alias
    // preparation, not one scan for every paragraph/sentence instance.
    expect(scan).toHaveBeenCalledTimes(2);
  });

  it.each([false, true])(
    "uses the current known-word snapshot for a late collocation (replaced=%s)",
    (replaceSnapshot) => {
      let loaded = false;
      const onWordPress = jest.fn();
      const props = {
        node: {
          ...paragraphNode,
          sentenceEndIndex: 4,
          sentences: ["Focus on clarity."],
        },
        knownWords: new Set([" FOCUS\n ON "]),
        onWordPress,
        getCollocations: () =>
          loaded
            ? [{ text: "focus on", start_word_idx: 0, end_word_idx: 1 }]
            : [],
      };
      const view = render(<NativeParagraphBlock {...props} />);
      if (replaceSnapshot)
        view.rerender(
          <NativeParagraphBlock {...props} knownWords={new Set()} />,
        );
      loaded = true;
      fireEvent.press(screen.getByTestId("token-4-focus"));
      expect(onWordPress).toHaveBeenCalledWith(
        replaceSnapshot ? "Focus on" : "Focus",
        "Focus on clarity.",
        4,
        undefined,
      );
    },
  );

  it("keeps highlighted token decoration attached to the text span", () => {
    render(
      <NativeParagraphBlock
        node={paragraphNode}
        showHighlights={true}
        getCollocations={() => []}
        onSentenceLayout={jest.fn()}
        onWordPress={jest.fn()}
        studyWordSet={new Set(["focus"])}
      />,
    );

    expect(
      flattenStyle(screen.getByTestId("token-4-focus").props.style),
    ).toMatchObject({
      backgroundColor: "rgba(255, 192, 0, 0.1)",
    });
  });

  it("expands token touch targets so marker taps are reliable", () => {
    render(
      <NativeParagraphBlock
        node={paragraphNode}
        showHighlights={true}
        getCollocations={() => []}
        onSentenceLayout={jest.fn()}
        onWordPress={jest.fn()}
      />,
    );

    expect(
      screen.getByTestId("token-4-focus").props.pressRetentionOffset,
    ).toMatchObject({
      bottom: 8,
      left: 4,
      right: 4,
      top: 8,
    });
  });

  it("keeps the tapped marker highlight synchronous while deferring cross-sentence highlights", () => {
    jest.useFakeTimers();
    try {
      render(
        <NativeParagraphBlock
          node={{
            ...paragraphNode,
            sentences: ["Focus on clarity.", "Focus helps memory."],
          }}
          showHighlights={true}
          getCollocations={() => []}
          onSentenceLayout={jest.fn()}
          onWordPress={jest.fn()}
        />,
      );

      fireEvent.press(screen.getByTestId("token-4-focus"));

      expect(
        flattenStyle(screen.getByTestId("token-4-focus").props.style),
      ).toMatchObject({
        backgroundColor: "rgba(255, 192, 0, 0.1)",
      });
      expect(
        flattenStyle(screen.getByTestId("token-5-focus").props.style),
      ).not.toMatchObject({
        backgroundColor: "rgba(255, 192, 0, 0.1)",
      });

      act(() => {
        jest.runAllTimers();
      });

      expect(
        flattenStyle(screen.getByTestId("token-5-focus").props.style),
      ).toMatchObject({
        backgroundColor: "rgba(255, 192, 0, 0.1)",
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it("does not wire sentence-level taps unless the sentence is marked unclear", () => {
    render(
      <NativeParagraphBlock
        node={paragraphNode}
        showHighlights={true}
        getCollocations={() => []}
        onSentenceLayout={jest.fn()}
        onWordPress={jest.fn()}
        onSentencePress={jest.fn()}
      />,
    );

    expect(screen.getByTestId("sentence-4").props.onPress).toBeUndefined();
  });

  it("passes unclear sentence info through sentence-level taps", () => {
    const onSentencePress = jest.fn();
    const unclearInfo = { unclear_choice: "grammar", sentence_index: 4 };

    render(
      <NativeParagraphBlock
        node={paragraphNode}
        showHighlights={true}
        getCollocations={() => []}
        onSentenceLayout={jest.fn()}
        onWordPress={jest.fn()}
        onSentencePress={onSentencePress}
        unclearSentenceMap={{ 4: unclearInfo }}
      />,
    );

    fireEvent.press(screen.getByTestId("sentence-4"));

    expect(onSentencePress).toHaveBeenCalledWith(
      "Focus on clarity.",
      4,
      unclearInfo,
    );
  });
});

describe("NativeImageBlock", () => {
  beforeEach(() => {
    jest.restoreAllMocks();
  });

  it("renders the provided mobile image asset url", () => {
    render(
      <NativeImageBlock
        node={imageNode}
        imageUrl="https://cdn.example.com/cover.jpg"
        resolveMissingDimensions={false}
      />,
    );

    expect(screen.getByLabelText("Cover").props.source).toEqual({
      uri: "https://cdn.example.com/cover.jpg",
    });
  });

  it("passes image alt and caption into lightbox presses", () => {
    const onPressImage = jest.fn();
    render(
      <NativeImageBlock
        node={imageNode}
        imageUrl="https://cdn.example.com/cover.jpg"
        resolveMissingDimensions={false}
        onPressImage={onPressImage}
      />,
    );

    fireEvent.press(screen.getByTestId("image-2"));

    expect(onPressImage).toHaveBeenCalledWith(
      "https://cdn.example.com/cover.jpg",
      "Cover",
      "Caption",
    );
  });

  it("uses remote image dimensions when backend metadata is missing", () => {
    const getSizeSpy = jest
      .spyOn(Image, "getSize")
      .mockImplementation((_uri, onSuccess) => {
        onSuccess(900, 1600);
      });

    render(
      <NativeImageBlock
        node={imageNode}
        imageUrl="https://cdn.example.com/page.jpg"
      />,
    );

    expect(getSizeSpy).toHaveBeenCalledWith(
      "https://cdn.example.com/page.jpg",
      expect.any(Function),
      expect.any(Function),
    );
    expect(
      flattenStyle(screen.getByLabelText("Cover").props.style),
    ).toMatchObject({
      aspectRatio: 900 / 1600,
    });
  });

  it("keeps a tiny prose ornament at its intrinsic width", () => {
    jest.spyOn(Image, "getSize").mockImplementation((_uri, onSuccess) => {
      onSuccess(82, 3);
    });

    render(
      <NativeImageBlock
        node={imageNode}
        imageUrl="https://cdn.example.com/ornament.jpg"
      />,
    );

    expect(
      flattenStyle(screen.getByTestId("image-2").props.style),
    ).toMatchObject({
      alignSelf: "center",
      maxWidth: "100%",
      width: 82,
    });
    expect(
      flattenStyle(screen.getByLabelText("Cover").props.style),
    ).toMatchObject({
      aspectRatio: 82 / 3,
    });
  });

  it("keeps page images full width even when their source dimensions are small", () => {
    render(
      <NativeImageBlock
        node={{ ...imageNode, imageWidth: 82, imageHeight: 3 }}
        imageUrl="https://cdn.example.com/page.jpg"
        presentation="page"
        resolveMissingDimensions={false}
      />,
    );

    expect(
      flattenStyle(screen.getByTestId("image-2").props.style),
    ).toMatchObject({
      width: "100%",
    });
  });

  it("keeps fallback dimensions when remote size resolution is disabled", () => {
    const getSizeSpy = jest.spyOn(Image, "getSize");

    render(
      <NativeImageBlock
        node={imageNode}
        imageUrl="https://cdn.example.com/page.jpg"
        fallbackAspectRatio={1.4}
        resolveMissingDimensions={false}
      />,
    );

    expect(getSizeSpy).not.toHaveBeenCalled();
    expect(
      flattenStyle(screen.getByLabelText("Cover").props.style),
    ).toMatchObject({
      aspectRatio: 1.4,
    });
  });
});
