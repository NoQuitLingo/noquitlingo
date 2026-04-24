export type PodcastEpisodePlayAction = "load" | "toggle";

interface ResolvePodcastEpisodePlayActionOptions {
  clickedEpisodeId: number;
  currentEpisodeId?: number | null;
  playbackErrorEpisodeId?: number | null;
}

export function resolvePodcastEpisodePlayAction({
  clickedEpisodeId,
  currentEpisodeId,
  playbackErrorEpisodeId,
}: ResolvePodcastEpisodePlayActionOptions): PodcastEpisodePlayAction {
  if (clickedEpisodeId !== currentEpisodeId) {
    return "load";
  }

  if (playbackErrorEpisodeId === clickedEpisodeId) {
    return "load";
  }

  return "toggle";
}
