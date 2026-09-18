import type { AudiobookLibraryItem } from "@lumoralingo/api";

import {
  AudiobookLibraryContent,
  AudiobookLibraryErrorState,
  AudiobookLibraryLoadingState,
} from "../../features/audiobook/screens/AudiobookLibraryParts";

const meta = {
  title: "Patterns/Mobile/Audiobook Library",
};

export default meta;

const noop = () => {};

const subtitleBook: AudiobookLibraryItem = {
  id: "story-audio-subtitles",
  title: "The Secret Garden",
  author: "Frances Hodgson Burnett",
  has_subtitles: true,
  track_count: 1,
};

const multiTrackBook: AudiobookLibraryItem = {
  id: "story-audio-multi-track",
  title: "English Listening Field Notes",
  author: "Lumora Studio",
  has_subtitles: true,
  track_count: 12,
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
  track_count: 4,
};

export const EmptyLibrary = {
  render: () => (
    <AudiobookLibraryContent books={[]} onAddFile={noop} onOpenBook={noop} />
  ),
};

export const SingleBookWithSubtitles = {
  render: () => (
    <AudiobookLibraryContent
      books={[subtitleBook]}
      onAddFile={noop}
      onOpenBook={noop}
    />
  ),
};

export const MultiTrackBook = {
  render: () => (
    <AudiobookLibraryContent
      books={[multiTrackBook]}
      onAddFile={noop}
      onOpenBook={noop}
    />
  ),
};

export const LongTitleAndAuthor = {
  render: () => (
    <AudiobookLibraryContent
      books={[longTitleBook]}
      onAddFile={noop}
      onOpenBook={noop}
    />
  ),
};

export const MixedLibrary = {
  render: () => (
    <AudiobookLibraryContent
      books={[subtitleBook, multiTrackBook, noSubtitleBook, longTitleBook]}
      onAddFile={noop}
      onOpenBook={noop}
    />
  ),
};

export const Loading = {
  render: () => <AudiobookLibraryLoadingState />,
};

export const Error = {
  render: () => <AudiobookLibraryErrorState onRetry={noop} />,
};

export const RetainedLibraryRefreshing = {
  render: () => (
    <AudiobookLibraryContent
      books={[subtitleBook, multiTrackBook, noSubtitleBook]}
      onAddFile={noop}
      refreshing
      onRefresh={noop}
      onOpenBook={noop}
    />
  ),
};

// A background refresh failure leaves the usable library unchanged.
export const RetainedLibraryRefreshFailed = {
  render: () => (
    <AudiobookLibraryContent
      books={[subtitleBook, multiTrackBook, noSubtitleBook]}
      onAddFile={noop}
      onRefresh={noop}
      onOpenBook={noop}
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
