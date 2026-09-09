import { act, render } from "@testing-library/react";
import { StrictMode, type ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SentenceRange } from "./readingNodes";

const renderer = vi.hoisted(() => ({
  publishOnMount: true,
  publish: null as ((range: SentenceRange | null) => void) | null,
}));

vi.mock("./ReadingVirtualizedRenderer", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("./ReadingVirtualizedRenderer")>();
  const React = await vi.importActual<typeof import("react")>("react");
  return {
    ...actual,
    default: function MockVirtualizedRenderer({
      onVisibleSentenceRangeChange,
    }: {
      onVisibleSentenceRangeChange: (range: SentenceRange | null) => void;
    }) {
      React.useLayoutEffect(() => {
        renderer.publish = onVisibleSentenceRangeChange;
        if (renderer.publishOnMount) {
          // A measured virtual list can publish before ReaderView's passive
          // effects, and need not repeat an unchanged range afterwards.
          onVisibleSentenceRangeChange({ start: 0, end: 0 });
        }
      }, [onVisibleSentenceRangeChange]);
      return null;
    },
  };
});

import ReaderView from "./ReaderView";

const sentences = ["The precise learner checked every clue."];
const makeProps = (): ComponentProps<typeof ReaderView> => ({
  article: {
    id: "epub:book:1",
    source_type: "epub",
    title: "First chapter",
    blocks: [{ type: "paragraph", sentences }],
    sentence_count: 1,
    metadata: { content_profile: "prose", progress_unit: "sentence" },
  },
  visibleCount: 1,
  setVisibleCount: vi.fn(),
  showWordlistHighlights: true,
  setShowWordlistHighlights: vi.fn(),
  wordbookSize: 1,
  selectedWord: null,
  onWordClick: vi.fn(),
  markerModeEnabled: false,
  setMarkerModeEnabled: vi.fn(),
  onBackToLibrary: vi.fn(),
  onImageClick: vi.fn(),
  loadCollocations: vi.fn(),
  onVisibleSentenceRangeChange: vi.fn(),
});

const reader = (props: ComponentProps<typeof ReaderView>) => (
  <MemoryRouter>
    <ReaderView {...props} />
  </MemoryRouter>
);

describe("ReaderView visible sentence ownership", () => {
  beforeEach(() => {
    renderer.publishOnMount = true;
    renderer.publish = null;
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        observe = vi.fn();
        disconnect = vi.fn();
      },
    );
  });

  afterEach(() => vi.unstubAllGlobals());

  it.each([false, true])(
    "retains the first layout publication for collocation loading (StrictMode: %s)",
    (strict) => {
      const props = makeProps();
      render(strict ? <StrictMode>{reader(props)}</StrictMode> : reader(props));

      expect(props.loadCollocations).toHaveBeenCalledWith(sentences);
      expect(props.onVisibleSentenceRangeChange).toHaveBeenLastCalledWith({
        start: 0,
        end: 0,
      });
    },
  );

  it("does not reuse a previous chapter's range before the new list publishes", () => {
    const props = makeProps();
    const view = render(reader(props));
    vi.mocked(props.loadCollocations!).mockClear();
    renderer.publishOnMount = false;
    const nextSentences = ["A new chapter has a different phrase."];
    view.rerender(
      reader({
        ...props,
        article: {
          ...props.article,
          id: "epub:book:2",
          blocks: [{ type: "paragraph", sentences: nextSentences }],
        },
      }),
    );

    expect(props.loadCollocations).not.toHaveBeenCalled();
    expect(props.onVisibleSentenceRangeChange).toHaveBeenLastCalledWith(null);
    act(() => renderer.publish?.({ start: 0, end: 0 }));
    expect(props.loadCollocations).toHaveBeenCalledWith(nextSentences);
  });

  it("preserves the measured range when the external listener changes", () => {
    const props = makeProps();
    const view = render(reader(props));
    renderer.publishOnMount = false;
    const onVisibleSentenceRangeChange = vi.fn();
    view.rerender(reader({ ...props, onVisibleSentenceRangeChange }));

    expect(onVisibleSentenceRangeChange).toHaveBeenLastCalledWith({
      start: 0,
      end: 0,
    });
  });

  it("retires old ranges and late reports across a chapter round trip", () => {
    const props = makeProps();
    const view = render(reader(props));
    const oldPublish = renderer.publish;
    renderer.publishOnMount = false;
    vi.mocked(props.loadCollocations!).mockClear();
    view.rerender(
      reader({ ...props, article: { ...props.article, id: "epub:book:2" } }),
    );
    act(() => oldPublish?.({ start: 0, end: 0 }));
    expect(props.loadCollocations).not.toHaveBeenCalled();
    view.rerender(reader(props));

    expect(props.loadCollocations).not.toHaveBeenCalled();
    expect(props.onVisibleSentenceRangeChange).toHaveBeenLastCalledWith(null);
    act(() => renderer.publish?.({ start: 0, end: 0 }));
    expect(props.loadCollocations).toHaveBeenCalledWith(sentences);
  });
});
