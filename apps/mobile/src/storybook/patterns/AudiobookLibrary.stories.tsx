import { useState } from "react";
import { Text } from "react-native";
import type { AudiobookLibraryItem } from "@noquitlingo/api";

import { StyledPressable } from "../../components/ui/StyledPressable";
import {
  AudiobookLibraryContent,
  AudiobookLibraryErrorState,
  AudiobookLibraryLoadingState,
} from "../../features/audiobook/screens/AudiobookLibraryParts";

const meta = {
  title: "Patterns/Mobile/Audiobook Library",
  parameters: { layout: "fullscreen", theme: "light" },
};

export default meta;

const noop = () => {};
const libraryActions = {
  onAddAudiobook: noop,
  onOpenBook: noop,
  onPlayBook: noop,
};

const subtitleBook: AudiobookLibraryItem = {
  id: "story-audio-subtitles",
  title: "The Secret Garden",
  author: "Frances Hodgson Burnett",
  has_subtitles: true,
  transcript_status: "completed",
  track_count: 1,
};

const multiTrackBook: AudiobookLibraryItem = {
  id: "story-audio-multi-track",
  title: "English Listening Field Notes",
  author: "NoQuitLingo Studio",
  has_subtitles: true,
  transcript_status: "completed",
  track_count: 12,
  source_kind: "rss",
  subscribed: true,
  feed_id: 12,
};

const noSubtitleBook: AudiobookLibraryItem = {
  id: "story-audio-no-subtitles",
  title: "Short Stories For Evening Practice",
  author: "M. R. James",
  has_subtitles: false,
  track_count: 1,
};

const longTitleBook: AudiobookLibraryItem = {
  id: "story-audio-long-title",
  title:
    "A Very Long Audiobook Title That Should Wrap Cleanly Across Two Lines Without Breaking The Card Layout",
  author:
    "An Author With An Equally Long Name For Testing Metadata Overflow In Compact Mobile Cards",
  has_subtitles: true,
  transcript_status: "completed",
  track_count: 4,
};

const fixtureBooks = [multiTrackBook, subtitleBook];

function ResetPreview({ onPress }: { onPress: () => void }) {
  return (
    <StyledPressable
      accessibilityRole="button"
      onPress={onPress}
      style={{
        minHeight: 44,
        justifyContent: "center",
        alignSelf: "flex-start",
      }}
    >
      <Text className="text-sm text-text-secondary">Reset preview</Text>
    </StyledPressable>
  );
}

function ActiveBookFixture({ resolving = false }: { resolving?: boolean }) {
  const initialPlayingBookId = resolving ? null : multiTrackBook.id;
  const [books, setBooks] = useState(fixtureBooks);
  const [playingBookId, setPlayingBookId] = useState(initialPlayingBookId);
  const [menuBookId, setMenuBookId] = useState<string | null>(null);

  return (
    <AudiobookLibraryContent
      {...libraryActions}
      books={books}
      resolvingBookId={resolving ? multiTrackBook.id : null}
      playingBookId={playingBookId}
      menuBookId={menuBookId}
      onToggleMenu={setMenuBookId}
      onPlayBook={(book) => {
        setPlayingBookId((current) => (current === book.id ? null : book.id));
        setMenuBookId(null);
      }}
      onRequestUnsubscribe={(book) => {
        setBooks((current) => current.filter((item) => item.id !== book.id));
        setMenuBookId(null);
      }}
      collectionFilter={
        <ResetPreview
          onPress={() => {
            setBooks(fixtureBooks);
            setPlayingBookId(initialPlayingBookId);
            setMenuBookId(null);
          }}
        />
      }
    />
  );
}

function FilteredEmptyFixture() {
  const [searchQuery, setSearchQuery] = useState("Ocean voyage");
  const query = searchQuery.trim().toLocaleLowerCase();
  const books = fixtureBooks.filter((book) =>
    `${book.title} ${book.author ?? ""}`.toLocaleLowerCase().includes(query),
  );

  return (
    <AudiobookLibraryContent
      {...libraryActions}
      books={books}
      unfilteredBookCount={fixtureBooks.length}
      searchQuery={searchQuery}
      onSearchQueryChange={setSearchQuery}
      onClearFilters={() => setSearchQuery("")}
      collectionFilter={
        <ResetPreview onPress={() => setSearchQuery("Ocean voyage")} />
      }
    />
  );
}

function ErrorFixture() {
  const [failed, setFailed] = useState(true);
  return failed ? (
    <AudiobookLibraryErrorState onRetry={() => setFailed(false)} />
  ) : (
    <AudiobookLibraryContent
      {...libraryActions}
      books={fixtureBooks}
      collectionFilter={<ResetPreview onPress={() => setFailed(true)} />}
    />
  );
}

export const EmptyLibrary = {
  render: () => <AudiobookLibraryContent {...libraryActions} books={[]} />,
};

export const SingleBookWithSubtitles = {
  render: () => (
    <AudiobookLibraryContent {...libraryActions} books={[subtitleBook]} />
  ),
};

export const MultiTrackBook = {
  render: () => (
    <AudiobookLibraryContent {...libraryActions} books={[multiTrackBook]} />
  ),
};

export const LongTitleAndAuthor = {
  render: () => (
    <AudiobookLibraryContent {...libraryActions} books={[longTitleBook]} />
  ),
};

export const MixedLibrary = {
  render: () => (
    <AudiobookLibraryContent
      {...libraryActions}
      books={[subtitleBook, multiTrackBook, noSubtitleBook, longTitleBook]}
    />
  ),
};

export const Loading = {
  render: () => <AudiobookLibraryLoadingState />,
};

export const Error = {
  render: () => <ErrorFixture />,
};

export const ErrorDark = {
  ...Error,
  parameters: { theme: "dark" },
};

export const ResolvingBookLight = {
  parameters: { theme: "light" },
  render: () => <ActiveBookFixture resolving />,
};

export const ResolvingBookDark = {
  ...ResolvingBookLight,
  parameters: { theme: "dark" },
};

export const PlayingBookLight = {
  parameters: { theme: "light" },
  render: () => <ActiveBookFixture />,
};

export const PlayingBookDark = {
  ...PlayingBookLight,
  parameters: { theme: "dark" },
};

export const FilteredEmptyLight = {
  parameters: { theme: "light" },
  render: () => <FilteredEmptyFixture />,
};

export const FilteredEmptyDark = {
  ...FilteredEmptyLight,
  parameters: { theme: "dark" },
};

export const RetainedLibraryRefreshing = {
  render: () => (
    <AudiobookLibraryContent
      {...libraryActions}
      books={[subtitleBook, multiTrackBook, noSubtitleBook]}
      refreshing
      onRefresh={noop}
    />
  ),
};

export const RetainedLibraryRefreshFailed = {
  render: () => (
    <AudiobookLibraryContent
      {...libraryActions}
      books={[subtitleBook, multiTrackBook, noSubtitleBook]}
      onRefresh={noop}
    />
  ),
};

export const RetainedLibraryRefreshingDark = {
  ...RetainedLibraryRefreshing,
  parameters: { theme: "dark" },
};

export const RetainedLibraryRefreshFailedDark = {
  ...RetainedLibraryRefreshFailed,
  parameters: { theme: "dark" },
};
