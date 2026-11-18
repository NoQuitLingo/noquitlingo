import { useRef, useSyncExternalStore, type ComponentType } from "react";
import { usePodcastStore } from "@lumoralingo/store";
import { audiobookPlaybackService } from "../services/AudiobookPlaybackService";

function hasActiveAudiobook() {
  const playback = audiobookPlaybackService.getSnapshot();
  return Boolean(
    playback.activeBookId &&
    playback.currentTrackId &&
    playback.currentTrackTitle,
  );
}

export default function PlayerBar() {
  const hasPodcast = usePodcastStore((state) => Boolean(state.currentEpisode));
  const hasAudiobook = useSyncExternalStore(
    audiobookPlaybackService.subscribe,
    hasActiveAudiobook,
    hasActiveAudiobook,
  );
  const content = useRef<ComponentType | null>(null);

  if (content.current === null && (hasPodcast || hasAudiobook)) {
    // Load the bundled presentation on its first session, then keep its owner
    // mounted across hidden routes and gaps in playback, as before.
    content.current = require("./PlayerBarContent").default;
  }

  const Content = content.current;
  return Content ? <Content /> : null;
}
