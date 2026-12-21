import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { StyleSheet, Text } from "react-native";
import {
  createReadingWordWise,
  ReadingWordWiseContext,
} from "@lumoralingo/shared";
import { applyReadingMarkerTap } from "../markerMode";
import { useReadingLookupCount } from "../useReadingLookupCount";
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
  getReviewKey,
  touchState,
}: {
  highlighted?: boolean;
  phrase?: boolean;
  getReviewKey?: () => string;
  touchState?: () => ReadingTouchState;
} = {}) {
  const lookup = jest.fn();
  const known = jest.fn();
  const result = render(
    <ReadingLexicalGestureContext.Provider
      value={
        getReviewKey
          ? { markKnown: known, getReviewKey }
          : { markKnown: known, lookup }
      }
    >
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

it("decreases the unopened Lookups badge after Quick Note mastery and keeps it down across refreshes", async () => {
  const knownTerms = new Set<string>();
  const saveLookup = jest.fn();
  let finishMastery!: () => void;
  const markKnown = jest.fn(
    (_term: string) =>
      new Promise<void>((resolve) => (finishMastery = resolve)),
  );

  function Reader({
    terms,
    historicalCount,
    language = "en",
  }: {
    terms: string[];
    historicalCount: number;
    language?: string;
  }) {
    const badge = useReadingLookupCount(
      "epub:book:0",
      terms,
      knownTerms,
      historicalCount,
      language,
    );
    return (
      <ReadingLexicalGestureContext.Provider
        value={{
          lookup: jest.fn(),
          markKnown: async (term) => {
            await markKnown(term);
            badge.setMastered(term, true);
            broadcastReadingMarkerHighlightRemoval(term);
          },
        }}
      >
        <NativeSentence
          text="A fragile box."
          sentenceIndex={0}
          onWordPress={(term) => {
            badge.rememberLookup(term);
            saveLookup(term);
          }}
        />
        <Text accessibilityLabel="Lookups">{badge.count}</Text>
      </ReadingLexicalGestureContext.Provider>
    );
  }

  const view = render(<Reader terms={["other"]} historicalCount={1} />);
  expect(screen.getByText("1")).toBeTruthy();
  tap("fragile");
  expect(screen.getByText("2")).toBeTruthy();
  advance(400);

  tap("fragile");
  tap("fragile");
  expect(markKnown).toHaveBeenCalledWith("fragile");
  expect(saveLookup).toHaveBeenCalledTimes(1);
  expect(screen.getByText("2")).toBeTruthy(); // No change before the write succeeds.

  await act(async () => finishMastery());
  expect(screen.getByText("1")).toBeTruthy();
  // A delayed live read has seen the lookup replay but not the mastery yet.
  view.rerender(<Reader terms={["fragile", "other"]} historicalCount={3} />);
  expect(screen.getByText("1")).toBeTruthy();
  // Once the server also excludes the term, it must not be subtracted again.
  view.rerender(<Reader terms={["other"]} historicalCount={3} />);
  expect(screen.getByText("1")).toBeTruthy();

  // Reclassifying the same source must not carry over local known overrides.
  view.rerender(
    <Reader language="es" terms={["fragile", "other"]} historicalCount={3} />,
  );
  expect(screen.getByText("2")).toBeTruthy();
});

it("keeps a pending Review tap from opening help or mastering the next target", () => {
  let key = "target:1";
  const { lookup, known } = setup({ getReviewKey: () => key });
  tap("fragile");
  key = "target:2";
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
  "restores both the highlight and the Word Wise hint when quick-marking after double-tap mastery (automatic=%s)",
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
    let finishWrite: (saved: boolean) => void = () => {};
    const persistKeepLearning = jest.fn(
      () => new Promise<boolean>((resolve) => (finishWrite = resolve)),
    );
    const saveLookup = jest.fn();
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
              onWordPress={(text) =>
                applyReadingMarkerTap({
                  lookup: {
                    key: "lookup",
                    text,
                    sentence,
                    sentenceIndex: 0,
                    sourceId: "epub:book:0",
                  },
                  wordWise: owner,
                  isCurrent: () => true,
                  keepLearning: known.has(text)
                    ? async () => {
                        const saved = await persistKeepLearning();
                        if (saved) setKnown(new Set());
                        return saved;
                      }
                    : undefined,
                  saveLookup,
                })
              }
            />
          </ReadingLexicalGestureContext.Provider>
        </ReadingWordWiseContext.Provider>
      );
    }
    const background = () =>
      StyleSheet.flatten(screen.getByTestId("token-0-fragile").props.style)
        .backgroundColor;
    render(<Reader />);
    act(() => owner.reveal("fragile", sentence));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(200);
    });
    const highlightedBackground = background();
    expect(highlightedBackground).toBeTruthy();
    expect(owner.getSnapshot(sentence)[0].gloss).toBe("easily broken");

    tap("fragile");
    tap("fragile");
    advance(500);
    expect(background()).not.toBe(highlightedBackground);
    expect(owner.getSnapshot(sentence)).toEqual([]);
    expect(saveLookup).not.toHaveBeenCalled();

    tap("fragile");
    expect(background()).not.toBe(highlightedBackground);
    expect(owner.getSnapshot(sentence)).toEqual([]);
    expect(persistKeepLearning).toHaveBeenCalledTimes(1);
    expect(saveLookup).not.toHaveBeenCalled();

    await act(async () => finishWrite(true));
    expect(background()).toBe(highlightedBackground);
    expect(owner.getSnapshot(sentence)[0].gloss).toBe("easily broken");
    expect(saveLookup).toHaveBeenCalledTimes(1);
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
