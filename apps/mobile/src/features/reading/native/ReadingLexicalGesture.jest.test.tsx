import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { NativeSentence } from "./NativeSentence";
import { ReadingLexicalGestureContext } from "./ReadingLexicalGestureContext";
import type { ReadingTouchState } from "./types";

const touch = (x = 20, y = 20) => ({
  nativeEvent: { pageX: x, pageY: y },
  stopPropagation: jest.fn(),
});
const advance = (ms: number) => act(() => jest.advanceTimersByTime(ms));
const tap = (text: string, settle = 100) => {
  const node = screen.getAllByText(text)[0];
  fireEvent(node, "pressIn", touch());
  fireEvent(node, "pressOut", touch());
  fireEvent.press(node, touch());
  advance(settle);
};

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.clearAllTimers();
  jest.useRealTimers();
});

function setup({
  highlighted = true,
  phrase = false,
  touchState,
}: {
  highlighted?: boolean;
  phrase?: boolean;
  touchState?: () => ReadingTouchState;
} = {}) {
  const lookup = jest.fn();
  const known = jest.fn();
  const result = render(
    <ReadingLexicalGestureContext.Provider value={known}>
      <NativeSentence
        text="A fragile box."
        sentenceIndex={0}
        studyWordSet={new Set(highlighted && !phrase ? ["fragile"] : [])}
        studyPhraseSet={new Set(highlighted && phrase ? ["fragile box"] : [])}
        collocations={
          phrase
            ? [
                {
                  text: "fragile box",
                  key_word: "box",
                  start_word_idx: 1,
                  end_word_idx: 2,
                },
              ]
            : []
        }
        getScrollTouchState={touchState}
        onWordPress={lookup}
      />
    </ReadingLexicalGestureContext.Provider>,
  );
  return { ...result, lookup, known };
}

it("marks a highlighted word known for two physical taps, not duplicate responder callbacks", () => {
  const { lookup, known } = setup();
  tap("fragile");
  expect(known).not.toHaveBeenCalled();
  expect(lookup).not.toHaveBeenCalled();
  tap("fragile");
  advance(500);
  expect(known).toHaveBeenCalledTimes(1);
  expect(known).toHaveBeenCalledWith("fragile");
  expect(lookup).not.toHaveBeenCalled();
});

it("recognizes a rapid second tap before the first fallback timer fires", () => {
  const { lookup, known } = setup();
  tap("fragile", 30);
  tap("fragile");
  advance(500);
  expect(known).toHaveBeenCalledTimes(1);
  expect(lookup).not.toHaveBeenCalled();
});

it("acts on the whole highlighted phrase when tapping different member words", () => {
  const { lookup, known } = setup({ phrase: true });
  tap("fragile");
  tap("box");
  advance(500);
  expect(known).toHaveBeenCalledWith("fragile box");
  expect(lookup).not.toHaveBeenCalled();
});

it.each([false, true])(
  "quick-adds an initially unhighlighted target once despite its local repaint (phrase=%s)",
  (phrase) => {
    const { lookup, known } = setup({ highlighted: false, phrase });
    tap("fragile");
    expect(lookup).toHaveBeenCalledTimes(1);
    tap(phrase ? "box" : "fragile");
    advance(500);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(known).not.toHaveBeenCalled();
  },
);

it("preserves a highlighted single activation and retires pending work on unmount", () => {
  const { lookup, known, unmount } = setup();
  tap("fragile");
  advance(400);
  expect(lookup).toHaveBeenCalledTimes(1);
  tap("fragile");
  unmount();
  advance(500);
  expect(lookup).toHaveBeenCalledTimes(1);
  expect(known).not.toHaveBeenCalled();
});

it("does not open lookup after a deferred single turns into scrolling", () => {
  let state: ReadingTouchState = {
    isScrollActive: false,
    isDragging: false,
    isMomentum: false,
    sinceScrollEndMs: null,
    sinceMomentumEndMs: null,
    sinceLastScrollEventMs: null,
  };
  const { lookup, known } = setup({ touchState: () => state });
  tap("fragile");
  state = {
    ...state,
    isDragging: true,
    sinceDragStartMs: 0,
    sinceLastScrollEventMs: 0,
  };
  advance(500);
  expect(lookup).not.toHaveBeenCalled();
  expect(known).not.toHaveBeenCalled();
});
