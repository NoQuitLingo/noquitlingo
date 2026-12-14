import { BookOpen, Loader2 } from "lucide-react";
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
  if (preparing || getTranscriptActionIconKind(status) === "loader") {
    return (
      <Loader2
        aria-hidden="true"
        className={`${size} motion-safe:animate-spin`}
      />
    );
  }
  return <BookOpen aria-hidden="true" className={size} />;
}
