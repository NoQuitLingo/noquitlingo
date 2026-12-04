import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { StrictMode, type ComponentProps } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SentenceRange } from "./readingNodes";
import { authService } from "@lumoralingo/api";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";

const cacheOwner = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => cacheOwner.cache,
}));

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
      onInitialPositionReady,
    }: {
      onVisibleSentenceRangeChange: (range: SentenceRange | null) => void;
      onInitialPositionReady?: () => void;
    }) {
      React.useLayoutEffect(() => {
        onInitialPositionReady?.();
      }, [onInitialPositionReady]);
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
  onBookComplete: vi.fn(),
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
    cacheOwner.cache = new ClientReadCache(createMemoryCacheStorage());
    const scope = createCacheScope("https://reader.test", "foreground");
    cacheOwner.cache.setScope(scope);
    authService.setSessionScope(scope);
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

  afterEach(() => {
    cleanup();
    cacheOwner.cache.dispose();
    authService.setSessionScope(null);
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("shows the desktop EPUB guide once when prose is ready and reopens it from More", () => {
    window.localStorage.clear();
    renderer.publishOnMount = false;
    const props = { ...makeProps(), enableReadingGuide: true };
    const guide = () => screen.queryByRole("dialog", { name: "Reading guide" });
    const firstOpen = render(reader(props));

    expect(guide()).not.toBeInTheDocument();
    act(() => renderer.publish?.({ start: 0, end: 0 }));
    expect(guide()).toBeInTheDocument();
    fireEvent.click(
      within(guide()!).getByRole("button", { name: "Close dialog" }),
    );
    expect(guide()).not.toBeInTheDocument();
    firstOpen.unmount();

    renderer.publishOnMount = true;
    render(reader(props));
    expect(guide()).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reader actions" }));
    fireEvent.click(screen.getByRole("button", { name: "Reading guide" }));
    expect(guide()).toBeInTheDocument();
  });

  it("does not prefetch the next core when the foreground chapter settles", async () => {
    vi.useFakeTimers();
    const props = makeProps();
    props.article.metadata = {
      ...props.article.metadata,
      toc: [
        { id: "first", source_id: props.article.id, title: "First" },
        { id: "second", source_id: "epub:book:2", title: "Second" },
      ],
    };
    props.onInitialPositionReady = vi.fn();
    const read = vi.spyOn(cacheOwner.cache, "read");
    render(reader(props));
    expect(props.onInitialPositionReady).toHaveBeenCalledWith(props.article.id);
    await act(async () => vi.advanceTimersByTimeAsync(1500));
    expect(read).not.toHaveBeenCalled();
  });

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
