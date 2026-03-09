export type PodcastPlayPauseAction = "play" | "pause";

export function buildPodcastPlayPauseEvent(
  episodeId: number | string | undefined,
  action: PodcastPlayPauseAction,
) {
  return {
    event_name: "podcast_play_pause",
    module: "podcast",
    action,
    source_type: "podcast",
    content_id: episodeId === undefined ? undefined : String(episodeId),
  };
}
