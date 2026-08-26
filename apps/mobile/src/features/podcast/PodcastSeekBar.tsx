import { PlaybackSeekBar } from "../player/PlaybackSeekBar";

type PodcastSeekBarProps = {
  positionMillis: number;
  durationMillis: number;
  isBuffering?: boolean;
  onSeek: (millis: number) => void | Promise<void>;
};

export function PodcastSeekBar({
  positionMillis,
  durationMillis,
  isBuffering = false,
  onSeek,
}: PodcastSeekBarProps) {
  return (
    <PlaybackSeekBar
      accessibilityLabel="Seek podcast"
      durationMillis={durationMillis}
      onSeek={onSeek}
      positionMillis={positionMillis}
      syncBlocked={isBuffering}
      testIDPrefix="podcast-seek-bar"
    />
  );
}
