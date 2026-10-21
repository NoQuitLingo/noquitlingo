import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  createReadingWordWise,
  ReadingWordWiseContext,
} from "@lumoralingo/shared";
import {
  broadcastReadingMarkerHighlightRemoval,
  NativeSentence,
} from "./NativeSentence";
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
    <ReadingLexicalGestureContext.Provider value={{ markKnown: known, lookup }}>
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

it.each([false, true])(
  "removes a manually revealed WordWise hint in the same mounted chapter after double-tap mastery (automatic=%s)",
  async (autoEnabled) => {
    const sentence = "A fragile box.";
    const owner = createReadingWordWise(async (items) => ({
      items: items.map(({ id }) => ({
        id,
        status: "ready",
        gloss: "easily broken",
      })),
    }));
    owner.configure({ active: true, autoEnabled });
    owner.setVisibleRange({ start: 0, end: 0 });
    function Reader() {
      const [known, setKnown] = React.useState(new Set<string>());
      return (
        <ReadingWordWiseContext.Provider value={owner}>
          <ReadingLexicalGestureContext.Provider
            value={{
              markKnown: (text) => {
                setKnown(new Set([text]));
                broadcastReadingMarkerHighlightRemoval(text, owner);
              },
              lookup: jest.fn(),
            }}
          >
            <NativeSentence
              text={sentence}
              sentenceIndex={0}
              studyWordSet={new Set(["fragile"])}
              knownWords={known}
              onWordPress={jest.fn()}
            />
          </ReadingLexicalGestureContext.Provider>
        </ReadingWordWiseContext.Provider>
      );
    }
    render(<Reader />);
    act(() => owner.reveal("fragile", sentence));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(200);
    });
    expect(owner.getSnapshot(sentence)[0].gloss).toBe("easily broken");
    tap("fragile");
    tap("fragile");
    await act(async () => {
      await jest.advanceTimersByTimeAsync(500);
    });
    expect(owner.getSnapshot(sentence)).toEqual([]);
    owner.configure({ active: false, autoEnabled: false });
  },
);

it.each([false, true])(
  "opens word/collocation lookup on long press without also marking on release (phrase=%s)",
  (phrase) => {
    const { lookup, known } = setup({ phrase, highlighted: !phrase });
    const token = screen.getAllByText("fragile")[0];
    fireEvent(token, "pressIn", touch());
    advance(500);
    fireEvent(token, "longPress", touch());
    advance(900);
    fireEvent(token, "pressOut", touch());
    fireEvent.press(token, touch());
    advance(500);
    expect(lookup).toHaveBeenCalledTimes(1);
    expect(lookup.mock.calls[0][0]).toBe(phrase ? "fragile box" : "fragile");
    expect(known).not.toHaveBeenCalled();
    tap("fragile");
    advance(400);
    expect(lookup).toHaveBeenCalledTimes(2);
  },
);

it("does not turn a dragged word into long-press lookup", () => {
  const { lookup, known } = setup();
  const token = screen.getAllByText("fragile")[0];
  fireEvent(token, "pressIn", touch());
  fireEvent(token, "touchMove", touch(40, 20));
  advance(500);
  fireEvent(token, "longPress", touch(40, 20));
  fireEvent(token, "pressOut", touch(40, 20));
  fireEvent.press(token, touch(40, 20));
  advance(500);
  expect(lookup).not.toHaveBeenCalled();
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
