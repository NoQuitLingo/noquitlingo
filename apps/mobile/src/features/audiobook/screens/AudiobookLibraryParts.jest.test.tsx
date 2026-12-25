import React from "react";
import { FlatList, ScrollView, StyleSheet, Text } from "react-native";
import {
  act,
  fireEvent,
  screen,
  within,
  waitFor,
} from "@testing-library/react-native";
import { renderWithProviders as render } from "../../../test/renderWithProviders";
import { ReduceMotion, withTiming } from "react-native-reanimated";
import type { AudiobookLibraryItem } from "@noquitlingo/api";
import { motionTokens } from "../../../styles/tokens";
import { CachedCoverImage } from "../../../components/CachedCoverImage";

const mockHaptic = jest.fn();
jest.mock("../../../lib/mobileHaptics", () => ({
  playMobileHaptic: (...args: unknown[]) => mockHaptic(...args),
}));

jest.mock("lucide-react-native", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const Icon = (props: Record<string, unknown>) =>
    ReactRuntime.createElement("Icon", props);
  return {
    BookOpen: Icon,
    FileText: Icon,
    Headphones: Icon,
    Images: Icon,
    MoreHorizontal: Icon,
    Pause: Icon,
    Play: Icon,
    Plus: Icon,
    Radio: Icon,
    RefreshCw: Icon,
    Search: Icon,
    Trash2: Icon,
    X: Icon,
  };
});

jest.mock("../../../components/CachedCoverImage", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const ReactNative =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    CachedCoverImage: jest.fn(
      ({ source, ...props }: { source: { uri?: string } }) =>
        ReactRuntime.createElement(ReactNative.View, {
          ...props,
          testID: "cached-audiobook-cover",
          accessibilityHint: source.uri,
        }),
    ),
  };
});

jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: number) => require("react").useRef({ value }).current,
  withTiming: jest.fn((value) => value),
}));

import {
  AudiobookLibraryCard,
  AudiobookLibraryContent,
  AudiobookLibraryErrorState,
  AudiobookLibraryLoadingState,
} from "./AudiobookLibraryParts";

const book: AudiobookLibraryItem = {
  id: "book-1",
  title: "Listening Practice",
  author: "NoQuitLingo Studio",
  cover_image_url: "/api/content/audiobook/books/book-1/cover",
  track_count: 13,
  transcript_status: "completed",
  source_kind: "rss",
  subscribed: true,
  feed_id: 42,
};

const renderLibrary = (
  props: Partial<React.ComponentProps<typeof AudiobookLibraryContent>> = {},
) => {
  const onAddAudiobook = jest.fn();
  const onOpenBook = jest.fn();
  const onPlayBook = jest.fn();
  const onToggleMenu = jest.fn();
  const onRequestUnsubscribe = jest.fn();
  render(
    <AudiobookLibraryContent
      books={[book]}
      onAddAudiobook={onAddAudiobook}
      onOpenBook={onOpenBook}
      onPlayBook={onPlayBook}
      onRequestUnsubscribe={onRequestUnsubscribe}
      onToggleMenu={onToggleMenu}
      {...props}
    />,
  );
  return {
    onAddAudiobook,
    onOpenBook,
    onPlayBook,
    onRequestUnsubscribe,
    onToggleMenu,
  };
};

beforeEach(() => jest.clearAllMocks());

const coverPlaceholder = () =>
  screen.getByTestId("audiobook-cover-placeholder", {
    includeHiddenElements: true,
  });

const card = (item: AudiobookLibraryItem) => (
  <AudiobookLibraryCard
    item={item}
    isMenuOpen={false}
    isPlaying={false}
    isResolving={false}
    onOpen={jest.fn()}
    onPlay={jest.fn()}
  />
);

const generatedCoverLabel = "Generated cover for Listening Practice, Audio";

describe("AudiobookLibraryContent", () => {
  it("keeps unchanged artwork out of action updates and dispatches the latest handlers", () => {
    const firstOpen = jest.fn(),
      nextOpen = jest.fn();
    const firstPlay = jest.fn(),
      nextPlay = jest.fn();
    const view = render(
      <AudiobookLibraryCard
        item={book}
        isMenuOpen={false}
        isPlaying={false}
        isResolving={false}
        onOpen={firstOpen}
        onPlay={firstPlay}
      />,
    );
    const renders = jest.mocked(CachedCoverImage).mock.calls.length;
    expect(renders).toBeGreaterThan(0);
    view.rerender(
      <AudiobookLibraryCard
        item={book}
        isMenuOpen={false}
        isPlaying={false}
        isResolving={false}
        onOpen={nextOpen}
        onPlay={nextPlay}
      />,
    );
    expect(jest.mocked(CachedCoverImage).mock.calls).toHaveLength(renders);
    fireEvent.press(
      screen.getByRole("button", { name: "Open audiobook Listening Practice" }),
    );
    fireEvent.press(
      screen.getByRole("button", {
        name: "Play Remote server audiobook Listening Practice",
      }),
    );
    expect(nextOpen).toHaveBeenCalledTimes(1);
    expect(nextPlay).toHaveBeenCalledTimes(1);
    expect(firstOpen).not.toHaveBeenCalled();
    expect(firstPlay).not.toHaveBeenCalled();
  });

  it("bounds initial audiobook rows without making later books unreachable", async () => {
    const books = Array.from({ length: 40 }, (_, id) => ({
      ...book,
      id: String(id),
      title: `Bounded audio ${id}`,
    }));
    renderLibrary({ books });
    expect(screen.queryAllByText(/^Bounded audio /)).toHaveLength(4);
    expect(screen.queryByText("Bounded audio 20")).toBeNull();
    const list = screen.UNSAFE_getByType(FlatList);
    const scroll = within(list).UNSAFE_getByType(ScrollView);
    fireEvent(scroll, "layout", {
      nativeEvent: { layout: { height: 800, width: 390, x: 0, y: 0 } },
    });
    for (let id = 0; id < 4; id += 2) {
      fireEvent(screen.getByText(`Bounded audio ${id}`), "layout", {
        nativeEvent: {
          layout: { height: 200, width: 390, x: 0, y: (id / 2) * 200 },
        },
      });
    }
    fireEvent(scroll, "contentSizeChange", 390, 4000);
    fireEvent.scroll(scroll, {
      nativeEvent: {
        contentOffset: { x: 0, y: 2000 },
        contentSize: { width: 390, height: 4000 },
        layoutMeasurement: { width: 390, height: 800 },
      },
    });
    await waitFor(() =>
      expect(screen.getByText("Bounded audio 20")).toBeTruthy(),
    );
  });

  it("uses the shared Library cover-grid skeleton while loading", () => {
    render(<AudiobookLibraryLoadingState embeddedInLibraryPager />);

    expect(screen.getAllByTestId("mobile-library-skeleton-row")).toHaveLength(
      2,
    );
    expect(
      screen.getAllByTestId("book-cover-points", {
        includeHiddenElements: true,
      }),
    ).toHaveLength(4);
    expect(screen.queryByTestId("mobile-library-toolbar")).toBeNull();
    expect(screen.queryByText(/\d+ items?$/)).toBeNull();
  });

  it("keeps error recovery without fabricating a zero-item summary", () => {
    const onRetry = jest.fn();
    render(
      <AudiobookLibraryErrorState embeddedInLibraryPager onRetry={onRetry} />,
    );
    expect(screen.queryByTestId("mobile-library-toolbar")).toBeNull();
    expect(screen.queryByText("0 items")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("offers one Add audiobook journey from the header and empty state", () => {
    const addAudiobook = jest.fn();
    const onSearchQueryChange = jest.fn();
    render(
      <AudiobookLibraryContent
        books={[]}
        onAddAudiobook={addAudiobook}
        onSearchQueryChange={onSearchQueryChange}
        onOpenBook={() => undefined}
        onPlayBook={() => undefined}
      />,
    );

    const actions = screen.getAllByRole("button", { name: "Add audiobook" });
    expect(actions).toHaveLength(2);
    fireEvent.press(actions[0]!);
    fireEvent.press(actions[1]!);
    expect(addAudiobook).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText("Search audiobooks")).toBeTruthy();
    fireEvent.changeText(
      screen.getByLabelText("Search audiobooks"),
      "new book",
    );
    expect(onSearchQueryChange).toHaveBeenCalledWith("new book");
    expect(screen.queryByText("0 items")).toBeNull();
    expect(screen.getByText("Add")).toBeTruthy();
    expect(screen.getByText(/MP3, M4A, M4B, WAV, or ZIP/)).toBeTruthy();
  });

  it("supports search and collection controls in the shared header", () => {
    const onSearchQueryChange = jest.fn();
    renderLibrary({
      collectionFilter: <Text>Collection filters</Text>,
      onSearchQueryChange,
      searchQuery: "listen",
      unfilteredBookCount: 1,
    });

    expect(screen.getByText("Collection filters")).toBeTruthy();
    expect(screen.queryByText("1 item")).toBeNull();
    fireEvent.changeText(
      screen.getByLabelText("Search audiobooks"),
      "practice",
    );
    fireEvent.press(screen.getByLabelText("Clear library search"));

    expect(onSearchQueryChange.mock.calls).toEqual([["practice"], [""]]);
  });

  it("offers one action to clear an empty filtered shelf", () => {
    const onClearFilters = jest.fn();
    render(
      <AudiobookLibraryContent
        books={[]}
        onClearFilters={onClearFilters}
        onOpenBook={() => undefined}
        onPlayBook={() => undefined}
        onSearchQueryChange={() => undefined}
        searchQuery="missing"
        unfilteredBookCount={2}
      />,
    );

    expect(screen.getByText("No matching audiobooks")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Show all items" }));
    expect(onClearFilters).toHaveBeenCalledTimes(1);
  });

  it("uses cover for play/pause with a haptic and metadata to open Now Playing", () => {
    const { onOpenBook, onPlayBook } = renderLibrary();
    expect(mockHaptic).not.toHaveBeenCalled();

    fireEvent.press(
      screen.getByRole("button", {
        name: "Play Remote server audiobook Listening Practice",
      }),
    );
    expect(onPlayBook).toHaveBeenCalledWith(book);
    expect(mockHaptic).toHaveBeenCalledTimes(1);
    expect(mockHaptic).toHaveBeenCalledWith("selection");

    fireEvent.press(
      screen.getByRole("button", {
        name: "Open audiobook Listening Practice",
      }),
    );
    expect(onOpenBook).toHaveBeenCalledWith(book);
    expect(mockHaptic).toHaveBeenCalledTimes(1);
  });

  it("renders a cached cover with neutral track and transcript metadata", () => {
    renderLibrary();

    expect(
      screen.getByTestId("cached-audiobook-cover").props.accessibilityHint,
    ).toContain("/api/content/audiobook/books/book-1/cover");
    expect(screen.getByText("13 tracks")).toBeTruthy();
    expect(screen.getByText("Transcribed · RSS audiobook")).toBeTruthy();
  });

  it("keeps a neutral cover skeleton until native display instead of flashing a fallback", () => {
    const { rerender } = render(card(book));
    const image = screen.getByTestId("cached-audiobook-cover");
    expect(coverPlaceholder()).toHaveStyle({ opacity: 1 });
    expect(screen.queryByLabelText(generatedCoverLabel)).toBeNull();
    expect(screen.getAllByText(book.title)).toHaveLength(1);
    expect(withTiming).not.toHaveBeenCalled();
    expect(image.props.transition).toBe(0);
    expect(image).toHaveStyle(StyleSheet.absoluteFill);

    fireEvent(image, "load");
    rerender(card({ ...book, track_count: 14 }));
    expect(withTiming).not.toHaveBeenCalled();
    expect(coverPlaceholder()).toHaveStyle({ opacity: 1 });

    fireEvent(image, "display");
    expect(withTiming).toHaveBeenCalledWith(
      0,
      expect.objectContaining({
        duration: motionTokens.duration.standard,
        reduceMotion: ReduceMotion.System,
      }),
    );
    // CachedCoverImage also publishes settlement after display; that must not
    // replace the displayed cover or restart its fade.
    fireEvent(image, "settled");
    rerender(card({ ...book, track_count: 15 }));
    expect(withTiming).toHaveBeenCalledTimes(1);
    expect(coverPlaceholder()).toHaveStyle({ opacity: 0 });
    expect(screen.queryByLabelText(generatedCoverLabel)).toBeNull();
    expect(screen.getByTestId("cached-audiobook-cover")).toBe(image);
  });

  it("uses the original shared book-style audio cover when artwork is absent", () => {
    render(card({ ...book, cover_image_url: null }));
    expect(screen.getByLabelText(generatedCoverLabel)).toBeTruthy();
    expect(screen.queryByTestId("cached-audiobook-cover")).toBeNull();
    expect(withTiming).toHaveBeenCalledWith(
      0,
      expect.objectContaining({ reduceMotion: ReduceMotion.System }),
    );
  });

  it("settles unavailable artwork to the shared generated cover without hiding metadata or actions", () => {
    const { onPlayBook } = renderLibrary();
    fireEvent(screen.getByTestId("cached-audiobook-cover"), "settled");
    expect(screen.getByLabelText(generatedCoverLabel)).toBeTruthy();
    expect(withTiming).toHaveBeenCalledWith(0, expect.any(Object));
    expect(screen.getByText("13 tracks")).toBeTruthy();
    fireEvent.press(
      screen.getByRole("button", {
        name: "Play Remote server audiobook Listening Practice",
      }),
    );
    expect(onPlayBook).toHaveBeenCalledWith(book);
  });

  it("falls back if previously displayed artwork becomes unavailable", () => {
    render(card(book));
    const image = screen.getByTestId("cached-audiobook-cover");
    fireEvent(image, "display");
    // Managed withdrawal deliberately does not emit a provider-fallback error.
    fireEvent(image, "unavailable");
    fireEvent(image, "settled");
    expect(screen.getByLabelText(generatedCoverLabel)).toBeTruthy();
    expect(withTiming).toHaveBeenCalledTimes(1);
  });

  it.each(["item", "artwork"])(
    "resets the skeleton and ignores late callbacks when %s changes",
    (identity) => {
      const { rerender } = render(card(book));
      const oldImage = screen.getByTestId("cached-audiobook-cover");
      const oldDisplay = oldImage.props.onDisplay;
      const oldSettled = oldImage.props.onSettled;
      fireEvent(oldImage, "display");
      expect(withTiming).toHaveBeenCalledTimes(1);
      jest.mocked(withTiming).mockClear();
      const nextBook =
        identity === "item"
          ? { ...book, id: "book-2", title: "Another book" }
          : {
              ...book,
              cover_image_url: "/api/content/audiobook/books/book-1/cover?v=2",
            };
      rerender(card(nextBook));
      expect(coverPlaceholder()).toHaveStyle({ opacity: 1 });
      act(() => {
        oldDisplay();
        oldSettled();
      });
      expect(withTiming).not.toHaveBeenCalled();
      expect(coverPlaceholder()).toHaveStyle({ opacity: 1 });
      fireEvent(screen.getByTestId("cached-audiobook-cover"), "display");
      expect(withTiming).toHaveBeenCalledTimes(1);
    },
  );

  it.each([null, "", "   "])(
    "does not reserve blank title/author rows when author is %p",
    (author) => {
      render(
        card({
          ...book,
          author,
          source_kind: "operator",
          transcript_status: null,
          provenance_label: "Built-in audiobook",
        }),
      );
      const metadataButton = screen.getByRole("button", {
        name: "Open audiobook Listening Practice",
      });
      expect(
        within(metadataButton).queryAllByText(/^\s+$/, {
          normalizer: (text) => text,
        }),
      ).toHaveLength(0);
      expect(
        within(metadataButton).getByText("Built-in audiobook"),
      ).toBeTruthy();
      expect(
        StyleSheet.flatten(
          within(metadataButton).getByText(book.title).props.style,
        ).height,
      ).toBeUndefined();
      expect(
        StyleSheet.flatten(metadataButton.props.style).height,
      ).toBeUndefined();
    },
  );

  it("keeps available authors and omits empty metadata", () => {
    render(card({ ...book, source_kind: "operator", transcript_status: null }));
    const metadataButton = screen.getByRole("button", {
      name: "Open audiobook Listening Practice",
    });
    expect(within(metadataButton).getByText("NoQuitLingo Studio")).toBeTruthy();
    expect(
      within(metadataButton).queryAllByText(/^\s+$/, {
        normalizer: (text) => text,
      }),
    ).toHaveLength(0);
    expect(metadataButton).toHaveStyle({ minHeight: 44 });
  });

  it("uses a neutral border for the active audiobook cover", () => {
    renderLibrary({ playingBookId: book.id });

    const activeCover = screen.getByRole("button", {
      name: "Pause audiobook",
    });
    const style = StyleSheet.flatten(activeCover.props.style);
    expect(style.borderColor).toBeTruthy();
    expect(style.borderWidth).toBe(1);
  });

  it("exposes unsubscribe from the subscribed RSS cover menu", () => {
    const { onRequestUnsubscribe, onToggleMenu } = renderLibrary({
      menuBookId: book.id,
    });

    fireEvent.press(
      screen.getByRole("button", {
        name: "Close options for Listening Practice",
      }),
    );
    expect(onToggleMenu).toHaveBeenCalledWith(null);

    fireEvent.press(
      screen.getByRole("button", {
        name: "Unsubscribe from Listening Practice",
      }),
    );
    expect(onRequestUnsubscribe).toHaveBeenCalledWith(book);
  });
});
