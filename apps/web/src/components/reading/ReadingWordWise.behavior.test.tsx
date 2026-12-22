import React, { useState } from "react";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createReadingWordWise,
  filterCollocationsByLevel,
  ReadingWordWiseContext,
} from "@noquitlingo/shared";
import type { WordWiseClient } from "@noquitlingo/api";
import { SentenceBlock } from "../content/shared/SentenceBlock";
import ReaderView from "./ReaderView";

vi.mock("react-virtuoso", async () => {
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    Virtuoso: React.forwardRef(function Fixture(
      props: {
        totalCount: number;
        itemContent: (index: number) => React.ReactNode;
      },
      _ref,
    ) {
      return (
        <div>
          {Array.from({ length: props.totalCount }, (_, index) => (
            <React.Fragment key={index}>
              {props.itemContent(index)}
            </React.Fragment>
          ))}
        </div>
      );
    }),
  };
});

let intersections: Array<(entries: Array<{ isIntersecting: boolean }>) => void>;
beforeEach(() => {
  vi.useFakeTimers();
  intersections = [];
  const rectangle = (element: HTMLElement) => {
    const index = [
      ...(element.parentElement?.querySelectorAll("[data-word]") || []),
    ].indexOf(element);
    return {
      x: Math.max(0, index) * 55,
      y: 0,
      left: Math.max(0, index) * 55,
      top: 0,
      width: element.hasAttribute("data-word") ? 50 : 400,
      height: 22,
      bottom: 22,
      right: Math.max(0, index) * 55 + 50,
      toJSON() {},
    };
  };
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      return rectangle(this);
    },
  );
  vi.spyOn(HTMLElement.prototype, "getClientRects").mockImplementation(
    function (this: HTMLElement) {
      return [rectangle(this)] as unknown as DOMRectList;
    },
  );
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      constructor(
        callback: (entries: Array<{ isIntersecting: boolean }>) => void,
      ) {
        intersections.push(callback);
      }
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("shows contextual tips only for visible rendered highlights and keeps token DOM intact", async () => {
  const client = vi.fn<WordWiseClient>().mockImplementation(async (items) => ({
    items: items.map(({ id }) => ({
      id,
      status: "ready",
      gloss: "short meaning",
    })),
  }));
  const controller = createReadingWordWise(client);
  controller.configure({ autoEnabled: true, active: true });
  const { container } = render(
    <ReadingWordWiseContext.Provider value={controller}>
      <SentenceBlock
        text="A fragile box takes off."
        highlightSet={new Set(["fragile", "box"])}
        knownWords={new Set(["box"])}
        studyPhraseSet={new Set(["takes off"])}
        collocations={[
          {
            text: "takes off",
            start_word_idx: 3,
            end_word_idx: 4,
            key_word: "take",
            difficulty: 2,
          },
        ]}
      />
    </ReadingWordWiseContext.Provider>,
  );
  const tokens = [...container.querySelectorAll("[data-word]")];
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(client).not.toHaveBeenCalled();
  act(() =>
    intersections.forEach((callback) => callback([{ isIntersecting: true }])),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(client.mock.calls[0][0].map((item) => item.term)).toEqual([
    "fragile",
    "takes off",
  ]);
  expect(
    screen.getAllByRole("button", { name: /: short meaning$/ }),
  ).toHaveLength(2);
  expect([...container.querySelectorAll("[data-word]")]).toEqual(tokens);
  fireEvent.focus(screen.getAllByRole("button")[0]);
  expect(screen.getAllByRole("button")[0]).toHaveAttribute(
    "aria-expanded",
    "true",
  );
  act(() => controller.configure({ autoEnabled: false, active: true }));
  expect(screen.queryByText("short meaning")).not.toBeInTheDocument();
  expect(container.querySelector('[data-word="fragile"]')).toBe(
    tokens.find((node) => node.getAttribute("data-word") === "fragile"),
  );
  act(() => controller.configure({ autoEnabled: true, active: true }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(screen.getAllByRole("button")[0]).toHaveAttribute(
    "aria-expanded",
    "false",
  );
  act(() => controller.configure({ autoEnabled: false, active: false }));
});

it("excludes unmarked detected collocations unless opted in, without changing token hosts", async () => {
  const client = vi.fn<WordWiseClient>().mockImplementation(async (items) => ({
    items: items.map(({ id }) => ({
      id,
      status: "ready",
      gloss: "short meaning",
    })),
  }));
  const controller = createReadingWordWise(client);
  controller.configure({ autoEnabled: true, active: true });
  render(
    <ReadingWordWiseContext.Provider value={controller}>
      <SentenceBlock
        text="A fragile box takes off."
        studyWordSet={new Set(["fragile"])}
        collocations={[
          {
            text: "takes off",
            start_word_idx: 3,
            end_word_idx: 4,
            key_word: "take",
            difficulty: 2,
          },
        ]}
      />
    </ReadingWordWiseContext.Provider>,
  );
  act(() =>
    intersections.forEach((callback) => callback([{ isIntersecting: true }])),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  const requestedTerms = client.mock.calls.flatMap(([items]) =>
    items.map((item) => item.term),
  );
  expect(requestedTerms).toEqual(["fragile"]);
  expect(
    screen.getByRole("button", { name: "fragile: short meaning" }),
  ).toBeInTheDocument();
  expect(
    screen.queryByRole("button", { name: "takes off: short meaning" }),
  ).not.toBeInTheDocument();
  const tokens = [...document.querySelectorAll("[data-word]")];

  act(() =>
    controller.configure({
      autoEnabled: true,
      active: true,
      includeUnhighlightedCollocations: true,
    }),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(client.mock.calls[1][0].map((item) => item.term)).toEqual([
    "takes off",
  ]);
  expect(
    screen.getByRole("button", { name: "takes off: short meaning" }),
  ).toBeInTheDocument();
  expect([...document.querySelectorAll("[data-word]")]).toEqual(tokens);

  act(() =>
    controller.configure({
      autoEnabled: true,
      active: true,
      includeUnhighlightedCollocations: false,
    }),
  );
  expect(
    screen.queryByRole("button", { name: "takes off: short meaning" }),
  ).not.toBeInTheDocument();
  act(() => controller.reveal("takes off", "A fragile box takes off."));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(
    screen.getByRole("button", { name: "takes off: short meaning" }),
  ).toBeInTheDocument();
  expect(client).toHaveBeenCalledTimes(2);
  act(() => controller.configure({ autoEnabled: false, active: false }));
});

it.each(["study", "wordbook", "mastered", "filtered"])(
  "respects %s phrase eligibility in automatic WordWise",
  async (kind) => {
    const client = vi
      .fn<WordWiseClient>()
      .mockImplementation(async (items) => ({
        items: items.map(({ id }) => ({
          id,
          status: "ready",
          gloss: "short meaning",
        })),
      }));
    const controller = createReadingWordWise(client);
    controller.configure({
      autoEnabled: true,
      active: true,
      includeUnhighlightedCollocations:
        kind === "mastered" || kind === "filtered",
    });
    const collocations = [
      {
        text: "takes off",
        start_word_idx: 3,
        end_word_idx: 4,
        key_word: "take",
        difficulty: 2 as const,
      },
    ];
    render(
      <ReadingWordWiseContext.Provider value={controller}>
        <SentenceBlock
          text="A fragile box takes off."
          studyPhraseSet={kind === "study" ? new Set(["takes off"]) : undefined}
          wordbookPhraseSet={
            kind === "wordbook" ? new Set(["takes off"]) : undefined
          }
          knownWords={kind === "mastered" ? new Set(["takes off"]) : undefined}
          collocations={filterCollocationsByLevel(
            collocations,
            kind === "filtered" ? "basic" : "core",
          )}
        />
      </ReadingWordWiseContext.Provider>,
    );
    act(() =>
      intersections.forEach((callback) => callback([{ isIntersecting: true }])),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    if (kind === "study" || kind === "wordbook") {
      expect(client.mock.calls[0][0].map((item) => item.term)).toEqual([
        "takes off",
      ]);
      expect(
        screen.getByRole("button", { name: "takes off: short meaning" }),
      ).toBeInTheDocument();
    } else {
      expect(client).not.toHaveBeenCalled();
      expect(
        screen.queryByRole("button", { name: "takes off: short meaning" }),
      ).not.toBeInTheDocument();
    }
    act(() => controller.configure({ autoEnabled: false, active: false }));
  },
);

it("keeps provider failures out of the paragraph and retries on demand", async () => {
  const client = vi
    .fn<WordWiseClient>()
    .mockRejectedValueOnce(new Error("private provider URL"))
    .mockImplementation(async (items) => ({
      items: items.map(({ id }) => ({
        id,
        status: "ready",
        gloss: "easily broken",
      })),
    }));
  const notify = vi.fn<(retry: () => void) => void>();
  const controller = createReadingWordWise(client, undefined, notify);
  controller.configure({ autoEnabled: true, active: true });
  render(
    <ReadingWordWiseContext.Provider value={controller}>
      <SentenceBlock
        text="A fragile box."
        studyWordSet={new Set(["fragile"])}
      />
    </ReadingWordWiseContext.Provider>,
  );
  act(() =>
    intersections.forEach((callback) => callback([{ isIntersecting: true }])),
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(notify).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: /try again/i })).toBeNull();
  expect(screen.queryByText(/private provider/)).not.toBeInTheDocument();
  act(() => notify.mock.calls[0][0]());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
  });
  expect(
    screen.getByRole("button", { name: "fragile: easily broken" }),
  ).toHaveTextContent("easily broken");
  act(() => controller.configure({ autoEnabled: false, active: false }));
});

const renderReader = (
  review = false,
  options: {
    gestures?: boolean;
    highlighted?: boolean;
    phrase?: boolean;
    marker?: boolean;
  } = {},
) => {
  const lookup = vi.fn();
  const markKnown = vi.fn();
  const quickHighlight = vi.fn();
  const save = vi.fn();
  function Harness() {
    const [enabled, setEnabled] = useState(false);
    const [highlighted, setHighlighted] = useState(
      options.highlighted ?? false,
    );
    const term = options.phrase ? "fragile box" : "fragile";
    return (
      <MemoryRouter>
        <ReaderView
          article={{
            id: "epub:test:0",
            title: "Example",
            source_type: "epub",
            blocks: [{ type: "paragraph", sentences: ["A fragile box."] }],
            sentence_count: 1,
            studyWordSet: new Set(highlighted && !options.phrase ? [term] : []),
            studyPhraseSet: new Set(
              highlighted && options.phrase ? [term] : [],
            ),
          }}
          visibleCount={1}
          setVisibleCount={() => {}}
          showWordlistHighlights={true}
          setShowWordlistHighlights={() => {}}
          wordbookSize={1}
          selectedWord={null}
          onWordClick={(...args) => {
            lookup(...args);
            if (options.marker) setHighlighted(true);
          }}
          onMarkKnown={options.gestures ? markKnown : undefined}
          markerModeEnabled={options.marker ?? false}
          setMarkerModeEnabled={() => {}}
          wordWiseEnabled={enabled}
          onToggleWordWise={() => {
            save(!enabled);
            setEnabled(!enabled);
          }}
          onQuickHighlight={(...args) => {
            quickHighlight(...args);
            setHighlighted(true);
          }}
          suppressReadingControls={review}
          onBackToLibrary={() => {}}
          onBookComplete={() => {}}
          onImageClick={() => {}}
        />
      </MemoryRouter>
    );
  }
  const result = render(<Harness />);
  return { ...result, lookup, quickHighlight, save, markKnown };
};

function tapModifier(key = "Control") {
  fireEvent.keyDown(window, { key });
  fireEvent.keyUp(window, { key });
}

it.each(["Control", "Meta"])(
  "shares the toolbar preference with double-tap %s and does not toggle for shortcuts",
  (key) => {
    const { save } = renderReader();
    const button = screen.getByRole("button", { name: "Show WordWise hints" });
    tapModifier(key);
    tapModifier(key);
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(save).toHaveBeenLastCalledWith(true);
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-pressed", "false");
    const calls = save.mock.calls.length;
    fireEvent.keyDown(window, { key });
    fireEvent.keyDown(window, { key: "c" });
    fireEvent.keyUp(window, { key: "c" });
    fireEvent.keyUp(window, { key });
    tapModifier(key);
    expect(save).toHaveBeenCalledTimes(calls);
  },
);

it("ignores modifier taps while editing, in dialogs, held down, or combined with pointer gestures", () => {
  const { container, save } = renderReader();
  const input = document.createElement("input");
  container.append(input);
  for (let n = 0; n < 2; n++) {
    fireEvent.keyDown(input, { key: "Control" });
    fireEvent.keyUp(input, { key: "Control" });
  }
  const dialog = document.createElement("dialog");
  dialog.open = true;
  container.append(dialog);
  tapModifier();
  tapModifier();
  dialog.remove();
  fireEvent.keyDown(window, { key: "Control" });
  vi.advanceTimersByTime(300);
  fireEvent.keyUp(window, { key: "Control" });
  tapModifier();
  fireEvent.pointerDown(container.querySelector('[data-word="fragile"]')!);
  tapModifier();
  expect(save).not.toHaveBeenCalled();
});

it("captures Ctrl/Command-click as a single quick highlight, while normal clicks still look up", () => {
  const { container, lookup, quickHighlight } = renderReader();
  const term = container.querySelector('[data-word="fragile"]')!;
  fireEvent.click(term, { ctrlKey: true });
  expect(quickHighlight).toHaveBeenCalledWith(
    "fragile",
    "A fragile box.",
    undefined,
    0,
  );
  expect(lookup).not.toHaveBeenCalled();
  fireEvent.click(term, { metaKey: true });
  expect(quickHighlight).toHaveBeenCalledTimes(2);
  fireEvent.click(term);
  expect(lookup).toHaveBeenCalledTimes(1);
});

it.each([
  { modifier: {}, phrase: false, marker: false },
  { modifier: { ctrlKey: true }, phrase: false, marker: false },
  { modifier: { metaKey: true }, phrase: true, marker: false },
  { modifier: {}, phrase: true, marker: true },
])(
  "marks highlighted Reading targets known without lookup ($phrase/$marker/$modifier)",
  ({ modifier, phrase, marker }) => {
    const { container, lookup, quickHighlight, markKnown } = renderReader(
      false,
      {
        gestures: true,
        highlighted: true,
        phrase,
        marker,
      },
    );
    const word = phrase ? "fragile box" : "fragile";
    const term = container.querySelector(`[data-word="${word}"]`)!;
    expect(term).toHaveAttribute("data-lexical-highlight", "true");
    fireEvent.click(term, { detail: 1, ...modifier });
    expect(lookup).not.toHaveBeenCalled();
    expect(quickHighlight).not.toHaveBeenCalled();
    fireEvent.click(term, { detail: 2, ...modifier });
    fireEvent.doubleClick(term, modifier);
    act(() => vi.advanceTimersByTime(500));
    expect(markKnown).toHaveBeenCalledExactlyOnceWith(word);
    expect(lookup).not.toHaveBeenCalled();
    expect(quickHighlight).not.toHaveBeenCalled();
  },
);

it.each([false, true])(
  "does not master a newly quick-highlighted double-click (marker=%s)",
  (marker) => {
    const { container, lookup, quickHighlight, markKnown } = renderReader(
      false,
      { gestures: true, marker },
    );
    const click = (detail: number) =>
      fireEvent.click(container.querySelector('[data-word="fragile"]')!, {
        detail,
        ctrlKey: !marker,
      });
    click(1);
    expect(container.querySelector('[data-word="fragile"]')).toHaveAttribute(
      "data-lexical-highlight",
      "true",
    );
    click(2);
    act(() => vi.advanceTimersByTime(500));
    expect(marker ? lookup : quickHighlight).toHaveBeenCalledTimes(1);
    expect(markKnown).not.toHaveBeenCalled();
  },
);

it("retains highlighted single lookup and cancels deferred lookup on unmount", () => {
  const { container, lookup, unmount } = renderReader(false, {
    gestures: true,
    highlighted: true,
  });
  const term = container.querySelector('[data-word="fragile"]')!;
  fireEvent.click(term, { detail: 1 });
  act(() => vi.advanceTimersByTime(400));
  expect(lookup).toHaveBeenCalledTimes(1);
  fireEvent.click(term, { detail: 1 });
  unmount();
  act(() => vi.advanceTimersByTime(400));
  expect(lookup).toHaveBeenCalledTimes(1);
});

it("does not enable WordWise or quick marking inside Article Review", () => {
  const { container, save, quickHighlight } = renderReader(true);
  expect(
    screen.queryByRole("button", { name: "Show WordWise hints" }),
  ).not.toBeInTheDocument();
  tapModifier();
  tapModifier();
  expect(save).not.toHaveBeenCalled();
  fireEvent.click(container.querySelector('[data-word="fragile"]')!, {
    ctrlKey: true,
  });
  expect(quickHighlight).not.toHaveBeenCalled();
});
