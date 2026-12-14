import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet, type MeasureOnSuccessCallback } from "react-native";
import {
  createReadingWordWise,
  filterCollocationsByLevel,
  ReadingWordWiseContext,
} from "@lumoralingo/shared";
import type { WordWiseTarget } from "@lumoralingo/api";
import { recordWordWisePlacement } from "../../diagnostics/wordWiseTrace";
import { NativeParagraphBlock } from "./NativeParagraphBlock";
import { NativeSentence, type NativeSentenceProps } from "./NativeSentence";

jest.mock("../../diagnostics/wordWiseTrace", () => ({
  WORDWISE_TRACE_ENABLED: true,
  recordWordWisePlacement: jest.fn(),
}));

const sentence = "A fragile box takes off.";
const response = (items: WordWiseTarget[]) => ({
  items: items.map(({ id }) => ({
    id,
    status: "ready" as const,
    gloss: "easily broken",
  })),
});
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());
const settle = async () => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(500);
  });
  // Native text measurements are unavailable in RNTL. Feed natural text widths,
  // not the clipped annotation box's width, through the real layout boundary.
  for (const probe of screen.queryAllByTestId(/^wordwise-measure-/, {
    includeHiddenElements: true,
  })) {
    const width =
      probe.props.children === "extremely painful"
        ? 90
        : probe.props.children === "resisting or protesting"
          ? 120
          : 70;
    fireEvent(probe, "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width, height: 16 } },
    });
  }
};
function renderSentence(
  controller: ReturnType<typeof createReadingWordWise>,
  props: Partial<NativeSentenceProps> = {},
) {
  const result = render(
    <ReadingWordWiseContext.Provider value={controller}>
      <NativeSentence text={sentence} sentenceIndex={0} {...props} />
    </ReadingWordWiseContext.Provider>,
    {
      // RNTL has no Yoga/native measurements. Geometry math has its own tests;
      // this boundary exercises annotation wiring without replacing token hosts.
      createNodeMock: (element) => ({
        measureLayout: (
          _row: unknown,
          success: (
            x: number,
            y: number,
            width: number,
            height: number,
          ) => void,
        ) => {
          const text = (element.props as { children?: unknown }).children;
          const x =
            text === "fragile"
              ? 25
              : text === "takes"
                ? 140
                : text === "off"
                  ? 200
                  : 190;
          success(x, 0, text === " " ? 7 : 45, 22);
        },
      }),
    },
  );
  let rowWidth = 300;
  for (const node of result.UNSAFE_root.findAll(
    (node) => typeof node.instance?.measureLayout === "function",
  )) {
    if (node.props.testID === "native-token-row-0") {
      node.instance.measure = (measured: MeasureOnSuccessCallback) =>
        measured(0, 0, rowWidth, 60, 0, 0);
    }
    node.instance.measureLayout = (
      _row: unknown,
      success: (x: number, y: number, width: number, height: number) => void,
    ) => {
      const text = node.props.children;
      if (text === "excruciating") {
        success(0, 0, 110, 22);
      } else if (text === "rebelling") {
        success(220, 42, 80, 22);
      } else {
        const x =
          text === "fragile"
            ? 25
            : text === "takes"
              ? 140
              : text === "off"
                ? 200
                : 190;
        success(x, 0, text === " " ? 7 : 45, 22);
      }
    };
  }
  const layoutSentenceRow = (width: number) => {
    rowWidth = width;
    fireEvent(screen.getByTestId("native-token-row-0"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width, height: 60 } },
    });
  };
  layoutSentenceRow(rowWidth);
  return layoutSentenceRow;
}

it("centers measured gloss text and only shifts enough to fit the row edge", async () => {
  const meanings: Record<string, string> = {
    excruciating: "extremely painful",
    rebelling: "resisting or protesting",
  };
  const client = jest.fn(async (items: WordWiseTarget[]) => ({
    items: items.map(({ id, term }) => ({
      id,
      status: "ready" as const,
      gloss: meanings[term],
    })),
  }));
  const controller = createReadingWordWise(client);
  controller.configure({ autoEnabled: true, active: true });
  controller.setVisibleRange({ start: 0, end: 0 });
  const layoutSentenceRow = renderSentence(controller, {
    text: "excruciating. rebelling.",
    studyWordSet: new Set(Object.keys(meanings)),
  });
  await settle();
  const first = screen.getByRole("button", {
    name: "excruciating: extremely painful",
  });
  const last = screen.getByRole("button", {
    name: "rebelling: resisting or protesting",
  });
  expect(StyleSheet.flatten(first.props.style)).toMatchObject({
    left: 8,
    width: 94,
    top: 24,
  });
  expect(StyleSheet.flatten(last.props.style)).toMatchObject({
    left: 176,
    width: 124,
    top: 66,
  });
  fireEvent.press(last, { stopPropagation: jest.fn() });
  expect(StyleSheet.flatten(last.props.style).width).toBe(300);
  fireEvent.press(last, { stopPropagation: jest.fn() });
  expect(StyleSheet.flatten(last.props.style).width).toBe(124);

  const staleMeasurement = screen.getByTestId("wordwise-measure-0-rebelling", {
    includeHiddenElements: true,
  }).props.onLayout;
  // Row width must update even when native token measurements are unchanged.
  layoutSentenceRow(250);
  await settle();
  const resized = screen.getByRole("button", {
    name: "rebelling: resisting or protesting",
  });
  expect(StyleSheet.flatten(resized.props.style)).toMatchObject({
    left: 126,
    width: 124,
  });
  act(() =>
    staleMeasurement({
      nativeEvent: { layout: { x: 0, y: 0, width: 1, height: 16 } },
    }),
  );
  expect(StyleSheet.flatten(resized.props.style).width).toBe(124);
  act(() => controller.configure({ autoEnabled: false, active: false }));
});

it("anchors a marked meaning below its token without replacing token hosts or opening lookup", async () => {
  const client = jest.fn(async (items: WordWiseTarget[]) => response(items));
  const controller = createReadingWordWise(client);
  controller.configure({ autoEnabled: false, active: true });
  controller.setVisibleRange({ start: 0, end: 0 });
  const lookup = jest.fn((word: string, text: string) =>
    controller.reveal(word, text, {
      id: 9,
      sentenceIndex: 0,
      record: jest.fn(),
    }),
  );
  renderSentence(controller, { onWordPress: lookup });
  expect(screen.queryByTestId("wordwise-hints-0")).toBeNull();
  const token = screen.getByTestId("token-0-fragile");
  fireEvent.press(token);
  await settle();
  expect(screen.getByText("easily broken")).toBeTruthy();
  const label = screen.getByRole("button", { name: "fragile: easily broken" });
  expect(recordWordWisePlacement).toHaveBeenCalledWith(
    9,
    "native-token-measured",
  );
  expect(recordWordWisePlacement).toHaveBeenCalledWith(
    9,
    "native-probe-measured",
  );
  fireEvent(label, "layout", {
    nativeEvent: { layout: { x: 10, y: 24, width: 70, height: 16 } },
  });
  expect(recordWordWisePlacement).toHaveBeenLastCalledWith(
    9,
    "native-label-layout",
  );
  expect(screen.getByTestId("token-0-fragile")).toBe(token);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(client).toHaveBeenCalledTimes(1);
  act(() => controller.configure({ autoEnabled: false, active: false }));
});

it("places hints on a shared prose line when the paragraph laid out before hints were enabled", async () => {
  const controller = createReadingWordWise(async (items) => ({
    items: items.map(({ id, term }) => ({
      id,
      status: "ready" as const,
      gloss: term === "fragile" ? "easily broken" : "leaves the ground",
    })),
  }));
  controller.configure({ autoEnabled: false, active: true });
  controller.setVisibleRange({ start: 0, end: 1 });
  const paragraph = (lightweight: boolean) => (
    <ReadingWordWiseContext.Provider value={controller}>
      <NativeParagraphBlock
        lightweight={lightweight}
        node={{
          kind: "paragraph",
          nodeId: "paragraph:shared-line",
          blockIndex: 0,
          sentenceStartIndex: 0,
          sentenceEndIndex: 1,
          sentences: ["A fragile box.", "It takes off."],
          flowSeparators: [" ", ""],
        }}
        getCollocations={(text) =>
          text === "It takes off."
            ? [{ text: "takes off", start_word_idx: 1, end_word_idx: 2 }]
            : []
        }
        onWordPress={(term, text) => controller.reveal(term, text)}
      />
    </ReadingWordWiseContext.Provider>
  );
  const result = render(paragraph(true));
  const rowId = "paragraph:shared-line:paragraph";
  fireEvent(screen.getByTestId(rowId), "layout", {
    nativeEvent: { layout: { width: 340, height: 62 } },
  });
  // Scrolling settles. The same native paragraph is now interactive, but its
  // dimensions haven't changed, so it doesn't deliver another layout event.
  result.rerender(paragraph(false));
  for (const host of result.UNSAFE_root.findAll(
    (node) => typeof node.instance?.measureLayout === "function",
  )) {
    if (host.props.testID === rowId) {
      host.instance.measure = (measured: MeasureOnSuccessCallback) =>
        measured(0, 0, 340, 62, 0, 0);
    }
    host.instance.measureLayout = (
      _row: unknown,
      success: (x: number, y: number, width: number, height: number) => void,
    ) => {
      const text = host.props.children;
      success(
        text === "fragile" ? 28 : text === "takes" ? 90 : 134,
        0,
        text === " " ? 7 : 45,
        22,
      );
    };
  }
  fireEvent.press(screen.getByText("takes"));
  await act(async () => jest.advanceTimersByTimeAsync(500));
  // The shared layer first mounts on reveal; let its post-commit frame
  // measure the newly attached token hosts before feeding the probe widths.
  await settle();

  const phraseTip = screen.getByRole("button", {
    name: "takes off: leaves the ground",
  });
  fireEvent.press(phraseTip, { stopPropagation: jest.fn() });
  // The expanded hint spans the paragraph minus its two 20-point insets.
  expect(StyleSheet.flatten(phraseTip.props.style).width).toBe(300);
  fireEvent.press(phraseTip, { stopPropagation: jest.fn() });

  fireEvent.press(screen.getByText("fragile"));
  await settle();
  const first = StyleSheet.flatten(
    screen.getByRole("button", { name: "fragile: easily broken" }).props.style,
  );
  const second = StyleSheet.flatten(phraseTip.props.style);
  expect(first.top).toBe(24);
  expect(second.top).toBe(first.top);
  expect(first.left + first.width).toBeLessThanOrEqual(second.left);
});

it("keeps existing tips visible while marking another word and receiving its gloss", async () => {
  let complete: (() => void) | undefined;
  const client = jest.fn(
    (items: WordWiseTarget[]) =>
      new Promise<ReturnType<typeof response>>((resolve) => {
        complete = () => resolve(response(items));
      }),
  );
  const controller = createReadingWordWise(client);
  controller.configure({ autoEnabled: true, active: true });
  controller.setVisibleRange({ start: 0, end: 0 });
  renderSentence(controller, {
    studyWordSet: new Set(["fragile"]),
    studyPhraseSet: new Set(["takes off"]),
    onWordPress: (word, text) => {
      controller.reveal(word, text);
    },
  });
  await settle();
  await act(async () => complete?.());
  await settle();
  const first = screen.getByRole("button", { name: "fragile: easily broken" });
  const last = screen.getByRole("button", { name: "takes off: easily broken" });
  const firstProbe = screen.getByTestId("wordwise-measure-0-fragile", {
    includeHiddenElements: true,
  });
  fireEvent.press(last, { stopPropagation: jest.fn() });

  fireEvent.press(screen.getByTestId("token-0-box"));
  expect(screen.getByRole("button", { name: "fragile: easily broken" })).toBe(
    first,
  );
  expect(screen.getByRole("button", { name: "takes off: easily broken" })).toBe(
    last,
  );
  expect(
    screen.getByTestId("wordwise-measure-0-fragile", {
      includeHiddenElements: true,
    }),
  ).toBe(firstProbe);
  expect(last.props.accessibilityState.expanded).toBe(true);
  await settle();
  const staleLoadingMeasurement = screen.getByTestId("wordwise-measure-0-box", {
    includeHiddenElements: true,
  }).props.onLayout;
  await act(async () => complete?.());
  // Check before the next native measurement, not only the settled final frame.
  expect(screen.getByRole("button", { name: "fragile: easily broken" })).toBe(
    first,
  );
  expect(screen.getByRole("button", { name: "takes off: easily broken" })).toBe(
    last,
  );
  await settle();
  const boxTip = screen.getByRole("button", { name: "box: easily broken" });
  const boxWidth = StyleSheet.flatten(boxTip.props.style).width;
  expect(boxWidth).toBeGreaterThan(5);
  act(() =>
    staleLoadingMeasurement({
      nativeEvent: { layout: { x: 0, y: 0, width: 1, height: 16 } },
    }),
  );
  expect(StyleSheet.flatten(boxTip.props.style).width).toBe(boxWidth);
  expect(last.props.accessibilityState.expanded).toBe(true);
  act(() => controller.configure({ autoEnabled: false, active: false }));
});

it("auto-loads highlighted collocations, excludes mastered terms and hides annotations independently", async () => {
  const client = jest.fn(async (items: WordWiseTarget[]) => response(items));
  const controller = createReadingWordWise(client);
  controller.configure({ autoEnabled: true, active: true });
  controller.setVisibleRange({ start: 0, end: 0 });
  renderSentence(controller, {
    highlightSet: new Set(["fragile", "box"]),
    knownWords: new Set(["box"]),
    studyPhraseSet: new Set(["takes off"]),
    collocations: [
      {
        text: "takes off",
        start_word_idx: 3,
        end_word_idx: 4,
        key_word: "take",
        difficulty: 2,
      },
    ],
  });
  await settle();
  expect(client.mock.calls[0][0].map((item) => item.term)).toEqual([
    "fragile",
    "takes off",
  ]);
  expect(screen.getAllByRole("button")).toHaveLength(2);
  const tip = screen.getByRole("button", { name: "takes off: easily broken" });
  fireEvent.press(tip, { stopPropagation: jest.fn() });
  expect(tip.props.accessibilityState.expanded).toBe(true);
  act(() => controller.configure({ autoEnabled: false, active: true }));
  expect(screen.queryByTestId("wordwise-hints-0")).toBeNull();
  expect(screen.getByTestId("token-0-fragile")).toBeTruthy();
  act(() => controller.configure({ autoEnabled: true, active: true }));
  await settle();
  expect(
    screen.getByRole("button", { name: "takes off: easily broken" }).props
      .accessibilityState.expanded,
  ).toBe(false);

  act(() => controller.reveal("box", sentence));
  await settle();
  expect(controller.getSnapshot(sentence)).toContainEqual(
    expect.objectContaining({ term: "box", status: "ready" }),
  );
  expect(
    screen.queryByRole("button", { name: "box: easily broken" }),
  ).toBeNull();
  act(() => controller.configure({ autoEnabled: false, active: false }));
});

it("excludes unmarked detected collocations unless opted in, without changing token hosts", async () => {
  const client = jest.fn(async (items: WordWiseTarget[]) => response(items));
  const controller = createReadingWordWise(client);
  controller.configure({ autoEnabled: true, active: true });
  controller.setVisibleRange({ start: 0, end: 0 });
  renderSentence(controller, {
    studyWordSet: new Set(["fragile"]),
    collocations: [
      {
        text: "takes off",
        start_word_idx: 3,
        end_word_idx: 4,
        key_word: "take",
        difficulty: 2,
      },
    ],
  });
  await settle();
  const requestedTerms = client.mock.calls.flatMap(([items]) =>
    items.map((item) => item.term),
  );
  expect(requestedTerms).toEqual(["fragile"]);
  expect(
    screen.getByRole("button", { name: "fragile: easily broken" }),
  ).toBeTruthy();
  expect(
    screen.queryByRole("button", { name: "takes off: easily broken" }),
  ).toBeNull();
  const token = screen.getByTestId("token-0-fragile");

  act(() =>
    controller.configure({
      autoEnabled: true,
      active: true,
      includeUnhighlightedCollocations: true,
    }),
  );
  await settle();
  expect(client.mock.calls[1][0].map((item) => item.term)).toEqual([
    "takes off",
  ]);
  expect(
    screen.getByRole("button", { name: "takes off: easily broken" }),
  ).toBeTruthy();
  expect(screen.getByTestId("token-0-fragile")).toBe(token);
  const retainedTip = screen.getByRole("button", {
    name: "fragile: easily broken",
  });

  act(() =>
    controller.configure({
      autoEnabled: true,
      active: true,
      includeUnhighlightedCollocations: false,
    }),
  );
  expect(
    screen.queryByRole("button", { name: "takes off: easily broken" }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "fragile: easily broken" })).toBe(
    retainedTip,
  );
  act(() => controller.reveal("takes off", sentence));
  await settle();
  expect(
    screen.getByRole("button", { name: "takes off: easily broken" }),
  ).toBeTruthy();
  expect(client).toHaveBeenCalledTimes(2);
  act(() => controller.configure({ autoEnabled: false, active: false }));
});

it.each(["study", "wordbook", "mastered", "filtered"])(
  "respects %s phrase eligibility in automatic WordWise",
  async (kind) => {
    const client = jest.fn(async (items: WordWiseTarget[]) => response(items));
    const controller = createReadingWordWise(client);
    controller.configure({
      autoEnabled: true,
      active: true,
      includeUnhighlightedCollocations:
        kind === "mastered" || kind === "filtered",
    });
    controller.setVisibleRange({ start: 0, end: 0 });
    const collocations = [
      {
        text: "takes off",
        start_word_idx: 3,
        end_word_idx: 4,
        key_word: "take",
        difficulty: 2 as const,
      },
    ];
    renderSentence(controller, {
      studyPhraseSet: kind === "study" ? new Set(["takes off"]) : undefined,
      wordbookPhraseSet:
        kind === "wordbook" ? new Set(["takes off"]) : undefined,
      knownWords: kind === "mastered" ? new Set(["takes off"]) : undefined,
      collocations: filterCollocationsByLevel(
        collocations,
        kind === "filtered" ? "basic" : "core",
      ),
    });
    await settle();
    if (kind === "study" || kind === "wordbook") {
      expect(client.mock.calls[0][0].map((item) => item.term)).toEqual([
        "takes off",
      ]);
      expect(
        screen.getByRole("button", { name: "takes off: easily broken" }),
      ).toBeTruthy();
    } else {
      expect(client).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("button", { name: "takes off: easily broken" }),
      ).toBeNull();
    }
    act(() => controller.configure({ autoEnabled: false, active: false }));
  },
);

it("removes failed hint slots and recovers on an explicit reveal without repeated failure feedback", async () => {
  const client = jest
    .fn(async (items: WordWiseTarget[]) => response(items))
    .mockRejectedValueOnce(new Error("private backend path"))
    .mockRejectedValueOnce(new Error("second provider failure"));
  const onFailure = jest.fn();
  const controller = createReadingWordWise(client, undefined, onFailure);
  controller.configure({ autoEnabled: true, active: true });
  controller.setVisibleRange({ start: 0, end: 0 });
  const lookup = jest.fn();
  renderSentence(controller, {
    studyWordSet: new Set(["fragile"]),
    onWordPress: lookup,
  });
  await settle();
  expect(screen.queryByText(/private backend/)).toBeNull();
  expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
  expect(screen.queryByTestId("wordwise-hints-0")).toBeNull();
  expect(onFailure).toHaveBeenCalledTimes(1);
  const reveal = () =>
    controller.reveal("fragile", client.mock.calls[0][0][0].context);
  act(reveal);
  await settle();
  expect(client).toHaveBeenCalledTimes(2);
  expect(onFailure).toHaveBeenCalledTimes(1);
  act(reveal);
  await settle();
  expect(screen.getByText("easily broken")).toBeTruthy();
  expect(lookup).not.toHaveBeenCalled();
  act(() => controller.configure({ autoEnabled: false, active: false }));
});
