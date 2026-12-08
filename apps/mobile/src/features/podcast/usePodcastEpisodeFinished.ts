import { usePodcastStore } from "@lumoralingo/store";

// Completion comes from a saved flag or the playback owner, not the seek clock.
export function usePodcastEpisodeFinished(
  episodeId: number,
  isSavedFinished = false,
) {
  return usePodcastStore(
    ({ currentEpisode }) =>
      isSavedFinished ||
      (currentEpisode?.id === episodeId && currentEpisode.is_finished === true),
  );
}
