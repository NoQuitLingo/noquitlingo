import { BookOpen, BookOpenText, Loader2 } from "lucide-react";
import {
  PODCAST_EPISODE_ACTION_ICON_CLASS,
  PODCAST_EPISODE_SWIPE_ICON_CLASS,
} from "./podcastEpisodeListStyles";
import {
  getTranscriptActionIconKind,
  type TranscriptVisualState,
} from "./transcriptStatus";

export function PodcastEpisodeTranscriptIcon({
  status,
  preparing = false,
  compact = false,
}: {
  status: TranscriptVisualState;
  preparing?: boolean;
  compact?: boolean;
}) {
  const size = compact
    ? PODCAST_EPISODE_SWIPE_ICON_CLASS
    : PODCAST_EPISODE_ACTION_ICON_CLASS;
  const kind = getTranscriptActionIconKind(status);
  if (preparing || kind === "loader") {
    return (
      <Loader2
        aria-hidden="true"
        className={`${size} motion-safe:animate-spin`}
      />
    );
  }
  const Book = kind === "book-text" ? BookOpenText : BookOpen;
  return <Book aria-hidden="true" className={size} />;
}
