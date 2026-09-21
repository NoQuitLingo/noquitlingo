import React from "react";
import { StyleSheet } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { AudiobookLibraryItem } from "@lumoralingo/api";

jest.mock("lucide-react-native", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const Icon = (props: Record<string, unknown>) =>
    ReactRuntime.createElement("Icon", props);
  return {
    BookOpen: Icon,
    Headphones: Icon,
    Images: Icon,
    MoreHorizontal: Icon,
    Pause: Icon,
    Play: Icon,
    Plus: Icon,
    Radio: Icon,
    RefreshCw: Icon,
    Trash2: Icon,
  };
});

jest.mock("../../../components/CachedCoverImage", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const ReactNative =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    CachedCoverImage: ({ source }: { source: { uri?: string } }) =>
      ReactRuntime.createElement(ReactNative.View, {
        testID: "cached-audiobook-cover",
        accessibilityHint: source.uri,
      }),
  };
});

import { AudiobookLibraryContent } from "./AudiobookLibraryParts";

const book: AudiobookLibraryItem = {
  id: "book-1",
  title: "Listening Practice",
  author: "Lumora Studio",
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

describe("AudiobookLibraryContent", () => {
  it("offers one Add audiobook journey from the header and empty state", () => {
    const addAudiobook = jest.fn();
    render(
      <AudiobookLibraryContent
        books={[]}
        onAddAudiobook={addAudiobook}
        onOpenBook={() => undefined}
        onPlayBook={() => undefined}
      />,
    );

    const actions = screen.getAllByRole("button", { name: "Add audiobook" });
    expect(actions).toHaveLength(2);
    fireEvent.press(actions[0]!);
    fireEvent.press(actions[1]!);
    expect(addAudiobook).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/MP3, M4A, M4B, WAV, or ZIP/)).toBeTruthy();
  });

  it("keeps cover playback and book details as separate actions", () => {
    const { onOpenBook, onPlayBook } = renderLibrary();

    fireEvent.press(
      screen.getByRole("button", {
        name: "Play Remote server audiobook Listening Practice",
      }),
    );
    expect(onPlayBook).toHaveBeenCalledWith(book);
    expect(onOpenBook).not.toHaveBeenCalled();

    fireEvent.press(
      screen.getByRole("button", {
        name: "Open audiobook Listening Practice",
      }),
    );
    expect(onOpenBook).toHaveBeenCalledWith(book);
  });

  it("renders a cached cover with neutral track and transcript metadata", () => {
    renderLibrary();

    expect(
      screen.getByTestId("cached-audiobook-cover").props.accessibilityHint,
    ).toContain("/api/content/audiobook/books/book-1/cover");
    expect(screen.getByText("13 tracks")).toBeTruthy();
    expect(screen.getByText("Transcribed · RSS audiobook")).toBeTruthy();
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
