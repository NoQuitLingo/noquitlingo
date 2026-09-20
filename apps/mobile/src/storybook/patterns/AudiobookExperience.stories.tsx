import { AudiobookExperiencePreview } from "../prototypes/AudiobookExperiencePreview";

export default {
  title: "Prototypes/Audiobook Experience/Mobile",
  parameters: { theme: "light", layout: "fullscreen" },
};

export const SubscribeAndListen = {
  render: () => (
    <AudiobookExperiencePreview
      initialScreen="subscribe"
      initialTranscript="missing"
    />
  ),
};
export const ListenLight = { render: () => <AudiobookExperiencePreview /> };
export const ListenDark = { ...ListenLight, parameters: { theme: "dark" } };
export const ChapterPicker = {
  render: () => <AudiobookExperiencePreview initialSheet="chapters" />,
};
export const BookDetails = {
  render: () => <AudiobookExperiencePreview initialScreen="book" />,
};
export const BookOptions = {
  name: "Subscription on book details",
  render: () => <AudiobookExperiencePreview initialScreen="book" />,
};
export const PlaybackSpeed = {
  name: "Playback speed · Inline Podcast control",
  render: () => <AudiobookExperiencePreview initialSpeedExpanded />,
};
export const TranscriptMissing = {
  render: () => <AudiobookExperiencePreview initialTranscript="missing" />,
};
export const TranscriptGenerating = {
  render: () => <AudiobookExperiencePreview initialTranscript="generating" />,
};
export const TranscriptFailed = {
  render: () => <AudiobookExperiencePreview initialTranscript="failed" />,
};
export const AudioVersionMismatch = {
  name: "Audio changed · Normal transcript action",
  render: () => <AudiobookExperiencePreview initialTranscript="mismatch" />,
};
export const PartialDownloads = {
  render: () => (
    <AudiobookExperiencePreview
      initialScreen="book"
      initialSheet="chapters"
      initialDownloadFailure
    />
  ),
};
export const ChaptersFromDownloads = {
  name: "Chapters from library",
  render: () => (
    <AudiobookExperiencePreview
      initialScreen="library"
      initialSheet="chapters"
      initialDownloadFailure
    />
  ),
};
export const OfflineLibrary = {
  render: () => <AudiobookExperiencePreview initialScreen="library" offline />,
};
export const OfflineLibraryDark = {
  ...OfflineLibrary,
  parameters: { theme: "dark" },
};
export const IntensiveLight = {
  render: () => <AudiobookExperiencePreview initialScreen="intensive" />,
};
export const IntensiveChapters = {
  render: () => (
    <AudiobookExperiencePreview
      initialScreen="intensive"
      initialSheet="chapters"
    />
  ),
};
export const IntensiveDark = {
  ...IntensiveLight,
  parameters: { theme: "dark" },
};
export const RemoveDownloads = {
  name: "Remove downloads · Inline confirmation",
  render: () => (
    <AudiobookExperiencePreview
      initialScreen="library"
      initialSheet="chapters"
      initialConfirmation="remove"
    />
  ),
};
export const UnsubscribeKeepsDownloads = {
  name: "Unsubscribe keeps downloads · Inline confirmation",
  render: () => (
    <AudiobookExperiencePreview
      initialScreen="book"
      initialConfirmation="unsubscribe"
    />
  ),
};
