import { useI18n } from "@lumoralingo/i18n/react";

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
  const { t } = useI18n();
  return (
    <PlaybackSeekBar
      accessibilityLabel={t("podcast:player.seek")}
      durationMillis={durationMillis}
      onSeek={onSeek}
      positionMillis={positionMillis}
      syncBlocked={isBuffering}
      testIDPrefix="podcast-seek-bar"
      thumbTone="foreground"
      trackTone="subtle"
    />
  );
}
