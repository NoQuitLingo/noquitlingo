import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  createReadingWordWise,
  ReadingWordWiseContext,
} from "@lumoralingo/shared";
import type { WordWiseTarget } from "@lumoralingo/api";
import { NativeSentence, type NativeSentenceProps } from "./NativeSentence";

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
  for (const node of result.UNSAFE_root.findAll(
    (node) => typeof node.instance?.measureLayout === "function",
  )) {
    node.instance.measureLayout = (
      _row: unknown,
      success: (x: number, y: number, width: number, height: number) => void,
    ) => {
      const text = node.props.children;
      const x =
        text === "fragile"
          ? 25
          : text === "takes"
            ? 140
            : text === "off"
              ? 200
              : 190;
      success(x, 0, text === " " ? 7 : 45, 22);
    };
  }
  fireEvent(screen.getByTestId("native-token-row-0"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 60 } },
  });
  return result;
}

it("anchors a marked meaning below its token without replacing token hosts or opening lookup", async () => {
  const client = jest.fn(async (items: WordWiseTarget[]) => response(items));
  const controller = createReadingWordWise(client);
  controller.configure({ autoEnabled: false, active: true });
  controller.setVisibleRange({ start: 0, end: 0 });
  const lookup = jest.fn((word: string, text: string) =>
    controller.reveal(word, text),
  );
  renderSentence(controller, { onWordPress: lookup });
  expect(screen.queryByTestId("wordwise-hints-0")).toBeNull();
  const token = screen.getByTestId("token-0-fragile");
  fireEvent.press(token);
  await settle();
  expect(screen.getByText("easily broken")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "fragile: easily broken" }),
  ).toBeTruthy();
  expect(screen.getByTestId("token-0-fragile")).toBe(token);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(client).toHaveBeenCalledTimes(1);
  act(() => controller.configure({ autoEnabled: false, active: false }));
});

it("auto-loads whole collocations, excludes mastered terms and hides annotations independently", async () => {
  const client = jest.fn(async (items: WordWiseTarget[]) => response(items));
  const controller = createReadingWordWise(client);
  controller.configure({ autoEnabled: true, active: true });
  controller.setVisibleRange({ start: 0, end: 0 });
  renderSentence(controller, {
    highlightSet: new Set(["fragile", "box"]),
    knownWords: new Set(["box"]),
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
  act(() => controller.configure({ autoEnabled: false, active: false }));
});

it("offers safe inline retry without triggering the highlighted word press", async () => {
  const client = jest
    .fn(async (items: WordWiseTarget[]) => response(items))
    .mockRejectedValueOnce(new Error("private backend path"));
  const controller = createReadingWordWise(client);
  controller.configure({ autoEnabled: true, active: true });
  controller.setVisibleRange({ start: 0, end: 0 });
  const lookup = jest.fn();
  renderSentence(controller, {
    studyWordSet: new Set(["fragile"]),
    onWordPress: lookup,
  });
  await settle();
  expect(screen.queryByText(/private backend/)).toBeNull();
  const stopPropagation = jest.fn();
  fireEvent.press(
    screen.getByRole("button", {
      name: /Hint unavailable. Your highlights are unchanged. Try again/,
    }),
    { stopPropagation },
  );
  expect(stopPropagation).toHaveBeenCalledTimes(1);
  await settle();
  expect(screen.getByText("easily broken")).toBeTruthy();
  expect(lookup).not.toHaveBeenCalled();
  act(() => controller.configure({ autoEnabled: false, active: false }));
});
