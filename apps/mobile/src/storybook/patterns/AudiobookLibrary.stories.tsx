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
  author: "Lumora Studio",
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
  render: () => <AudiobookLibraryErrorState onRetry={noop} />,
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
