export const PODCAST_PLAYBACK_SPEED_OPTIONS = [
  0.5, 0.75, 1, 1.25, 1.5, 1.75, 2,
] as const;

export type PodcastPlayerPrimaryAction = {
  key: "speed";
  label: string;
  value: string;
  enabled: boolean;
};

export function getPodcastPlayerPrimaryActions({
  playbackRate,
}: {
  playbackRate: number;
}): PodcastPlayerPrimaryAction[] {
  return [
    {
      key: "speed",
      label: "Speed",
      value: `${playbackRate}x`,
      enabled: true,
    },
  ];
}
