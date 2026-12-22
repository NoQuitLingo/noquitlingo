import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { StrictMode, type ComponentProps } from "react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SentenceRange } from "./readingNodes";
import { authService } from "@noquitlingo/api";
import { message } from "@noquitlingo/i18n";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";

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

const desktopGuideProps = () => ({
  ...makeProps(),
  desktopReader: true,
  readingGuideReady: true,
});
const reader = (props: ComponentProps<typeof ReaderView>) => (
  <MemoryRouter>
    <ReaderView {...props} />
  </MemoryRouter>
);
const getGuide = () => screen.getByRole("region", { name: "Reading guide" });
const queryGuide = () =>
  screen.queryByRole("region", { name: "Reading guide" });
const more = () => screen.getByRole("button", { name: "Reader actions" });

describe("ReaderView visible sentence ownership", () => {
  beforeEach(() => {
    cacheOwner.cache = new ClientReadCache(createMemoryCacheStorage());
    const scope = createCacheScope("https://reader.test", "foreground");
    cacheOwner.cache.setScope(scope);
    authService.setSessionScope(scope);
    renderer.publishOnMount = true;
    renderer.publish = null;
    window.localStorage.removeItem("lumoralingo:reading-guide:v1:dismissed");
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

  it("presents the Desktop guide after prose is ready and remembers its first display", () => {
    renderer.publishOnMount = false;
    const props = desktopGuideProps();
    const firstOpen = render(reader(props));

    expect(queryGuide()).not.toBeInTheDocument();
    act(() => renderer.publish?.({ start: 0, end: 0 }));
    expect(getGuide()).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Toggle wordbook highlights" }),
    ).toHaveFocus();
    firstOpen.unmount(); // Seeing it is enough; no dismissal or completion required.

    renderer.publishOnMount = true;
    render(reader(props));
    expect(queryGuide()).not.toBeInTheDocument();
    fireEvent.click(more());
    fireEvent.click(screen.getByRole("button", { name: "Reading guide" }));
    fireEvent.click(within(getGuide()).getByRole("button", { name: "Skip" }));
    expect(queryGuide()).not.toBeInTheDocument();
    expect(more()).toHaveFocus();
  });

  it("walks through Mobile's lesson order without changing reader preferences, vocabulary or chapter", async () => {
    const props = {
      ...desktopGuideProps(),
      wordbookSize: 0,
      customWordbookBanner: message("reading:reader.wordbookBanner"),
      onToggleWordWise: vi.fn(),
      onMarkKnown: vi.fn(),
      onQuickHighlight: vi.fn(),
      onTocOpen: vi.fn(),
      onNavigateToSource: vi.fn(),
    };
    props.article.metadata!.toc = [
      { id: "first", source_id: props.article.id, title: "First" },
      { id: "second", source_id: "epub:book:2", title: "Second" },
    ];
    render(reader(props));

    const click = (name: string | RegExp) =>
      fireEvent.click(screen.getByRole("button", { name }), { detail: 1 });
    const instruction = () => within(getGuide()).getByRole("status");
    const hasHint = (text: string) => within(getGuide()).queryByText(text);
    const lookupDialog = () =>
      screen.getByRole("dialog", { name: "Lookup stone bridge" });
    const closeLookup = () =>
      within(lookupDialog()).getByRole("button", { name: "Close dictionary" });
    const contents = () =>
      screen.getByRole("complementary", { name: "Table of contents" });
    const highlights = "Toggle wordbook highlights";
    const wordWise = "Show WordWise hints";

    expect(instruction()).toHaveTextContent("Turn on wordbook highlights");
    click(highlights);
    expect(instruction()).toHaveTextContent("Turn off wordbook highlights");
    click(highlights);
    click("stone bridge");
    expect(
      within(lookupDialog()).getByText("A bridge made of stone."),
    ).toBeVisible();
    expect(
      within(lookupDialog()).queryByRole("button", {
        name: /Mark Known|Add to Review/,
      }),
    ).not.toBeInTheDocument();
    expect(closeLookup()).toHaveFocus();
    fireEvent.keyDown(closeLookup(), { key: "Escape" });
    expect(instruction()).toHaveTextContent("Turn on Marker mode");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Marker mode off" }),
    ).toHaveFocus();
    click("Marker mode off");
    click("stone bridge");
    expect(hasHint("stone crossing")).toBeVisible();
    expect(instruction()).toHaveTextContent("Turn off Marker mode");
    click("Marker mode on");
    click("stone bridge");
    await screen.findByRole("dialog", { name: "Lookup stone bridge" });
    fireEvent.click(closeLookup());
    expect(instruction()).toHaveTextContent("Turn on WordWise");
    click(wordWise);
    click(highlights);
    expect(hasHint("small lamp")).toBeVisible();
    click(wordWise);
    expect(hasHint("small lamp")).not.toBeInTheDocument();
    expect(hasHint("stone crossing")).not.toBeInTheDocument();
    click(wordWise);
    expect(instruction()).toHaveTextContent("Double-click “stone bridge”");
    const markKnown = screen.getByRole("button", {
      name: "stone bridge: Mark Known",
    });
    expect(markKnown).toHaveFocus();
    fireEvent.click(markKnown, { detail: 0 });
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(hasHint("stone crossing")).not.toBeInTheDocument();
    expect(instruction()).toHaveTextContent("try switching chapters");
    click(/^TOC/);
    const chapterTwo = () =>
      within(contents()).getByRole("button", { name: "Chapter 2" });
    expect(chapterTwo()).toHaveFocus();
    expect(
      within(contents()).getByRole("button", { name: /^Chapter 1/ }),
    ).toHaveAttribute("aria-current", "page");
    fireEvent.click(
      within(contents()).getByRole("button", {
        name: "Close table of contents",
      }),
    );
    expect(screen.getByRole("button", { name: /^TOC/ })).toHaveFocus();
    click(/^TOC/);
    fireEvent.click(chapterTwo());
    expect(
      screen.queryByRole("complementary", { name: "Table of contents" }),
    ).not.toBeInTheDocument();
    const chapterSample = within(getGuide()).getByText(
      "We followed the river home.",
    );
    click("Reader actions");
    const study = screen.getByRole("button", { name: "Sentence Study" });
    expect(study).toBeVisible();
    expect(chapterSample).toBeVisible();
    expect(
      screen.queryByText(/No custom wordbook imported/),
    ).not.toBeInTheDocument();
    fireEvent.keyDown(study, { key: "Escape" });
    expect(study).not.toBeVisible();
    expect(chapterSample).toBeVisible();
    expect(more()).toHaveFocus();
    click("Reader actions");
    fireEvent.pointerDown(chapterSample);
    expect(study).not.toBeVisible();
    expect(chapterSample).toBeVisible();
    fireEvent.click(within(getGuide()).getByRole("button", { name: "Close" }));
    expect(queryGuide()).not.toBeInTheDocument();
    expect(more()).toHaveFocus();
    const unavailableHighlights = screen.getByRole("button", {
      name: highlights,
    });
    expect(unavailableHighlights).toHaveAttribute("aria-disabled", "true");
    expect(unavailableHighlights).toHaveAccessibleDescription(
      /Go to Settings to import your own list/,
    );
    fireEvent.click(unavailableHighlights);

    expect(props.setShowWordlistHighlights).not.toHaveBeenCalled();
    expect(props.setMarkerModeEnabled).not.toHaveBeenCalled();
    expect(props.onToggleWordWise).not.toHaveBeenCalled();
    expect(props.onWordClick).not.toHaveBeenCalled();
    expect(props.onMarkKnown).not.toHaveBeenCalled();
    expect(props.onQuickHighlight).not.toHaveBeenCalled();
    expect(props.onTocOpen).not.toHaveBeenCalled();
    expect(props.onNavigateToSource).not.toHaveBeenCalled();

    click(/^TOC/);
    expect(
      within(contents()).getByRole("button", { name: "Second" }),
    ).toBeVisible();
    expect(props.onTocOpen).toHaveBeenCalledOnce();
  });

  it("lets the reader try toolbar controls out of order, even during a sample lookup", () => {
    const props = {
      ...desktopGuideProps(),
      onToggleWordWise: vi.fn(),
      onTocOpen: vi.fn(),
      onNavigateToSource: vi.fn(),
    };
    props.article.metadata!.toc = [
      { id: "first", source_id: props.article.id, title: "First" },
      { id: "second", source_id: "epub:book:2", title: "Second" },
    ];
    render(reader(props));

    const toolbar = (name: string | RegExp) =>
      screen.getByRole("button", { name });
    const wordWise = toolbar("Show WordWise hints");
    const highlights = toolbar("Toggle wordbook highlights");
    const marker = toolbar("Marker mode off");
    const sampleHint = () => within(getGuide()).queryByText("stone crossing");
    const sampleDefinition = () =>
      screen.queryByRole("dialog", { name: "Lookup stone bridge" });
    const contents = () =>
      screen.queryByRole("complementary", { name: "Table of contents" });

    // WordWise is useful on the very first click, without flipping the other tools.
    fireEvent.click(wordWise);
    expect(sampleHint()).toBeVisible();
    expect(highlights).toHaveAttribute("aria-pressed", "false");
    expect(marker).toHaveAttribute("aria-pressed", "false");
    fireEvent.click(
      within(getGuide()).getByRole("button", { name: "stone bridge" }),
    );
    expect(sampleDefinition()).toBeVisible();
    expect(sampleDefinition()).not.toHaveAttribute("aria-modal");

    fireEvent.click(marker);
    expect(sampleDefinition()).not.toBeInTheDocument();
    expect(marker).toHaveAttribute("aria-pressed", "true");
    expect(sampleHint()).toBeVisible();
    fireEvent.click(wordWise);
    expect(sampleHint()).not.toBeInTheDocument();
    expect(marker).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(toolbar(/^TOC/));
    expect(contents()).toBeVisible();
    fireEvent.click(more());
    expect(contents()).not.toBeInTheDocument();
    expect(toolbar("Sentence Study")).toBeVisible();
    expect(getGuide()).toBeVisible();
    fireEvent.keyDown(more(), { key: "Escape" });
    fireEvent.click(toolbar(/^TOC/));
    fireEvent.click(
      within(contents()!).getByRole("button", { name: "Chapter 2" }),
    );
    expect(
      within(getGuide()).getByText("We followed the river home."),
    ).toBeVisible();

    expect(props.onWordClick).not.toHaveBeenCalled();
    expect(props.setMarkerModeEnabled).not.toHaveBeenCalled();
    expect(props.onToggleWordWise).not.toHaveBeenCalled();
    expect(props.onTocOpen).not.toHaveBeenCalled();
    expect(props.onNavigateToSource).not.toHaveBeenCalled();
  });

  it("opens Study from a nonmodal Desktop More panel and preserves the Browser Study button", () => {
    function Destination() {
      const { pathname, search } = useLocation();
      return (
        <output aria-label="Destination">
          {pathname}
          {search}
        </output>
      );
    }

    const props = { ...desktopGuideProps(), readingGuideReady: false };
    const view = render(
      <MemoryRouter>
        <ReaderView {...props} />
        <Destination />
      </MemoryRouter>,
    );
    expect(
      screen.queryByRole("button", { name: "Study" }),
    ).not.toBeInTheDocument();
    fireEvent.click(more());
    const study = () => screen.getByRole("button", { name: "Sentence Study" });
    expect(study()).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.keyDown(study(), { key: "Escape" });
    expect(more()).toHaveFocus();
    expect(more()).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(more());
    fireEvent.pointerDown(screen.getByRole("main"));
    expect(
      screen.queryByRole("button", { name: "Sentence Study" }),
    ).not.toBeInTheDocument();
    fireEvent.click(more());
    fireEvent.click(study());
    expect(screen.getByLabelText("Destination")).toHaveTextContent(
      "/sentence-study?source_id=epub%3Abook%3A1",
    );
    view.unmount();

    render(
      reader({
        ...makeProps(),
        wordbookSize: 0,
        customWordbookBanner: message("reading:reader.wordbookBanner"),
      }),
    );
    expect(screen.getByRole("button", { name: "Study" })).toBeVisible();
    expect(screen.getByText(/No custom wordbook imported/)).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Reader actions" }),
    ).not.toBeInTheDocument();
    expect(queryGuide()).not.toBeInTheDocument();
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
