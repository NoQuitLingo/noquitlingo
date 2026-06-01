import type { ViewStyle } from "react-native";

import {
  STYLE_BORDER_DEFAULT,
  STYLE_BORDER_SUBTLE,
  STYLE_CURRENT_EPISODE_CARD,
} from "./podcastStyles";

export const getEpisodeCardPresentation = (
  isCurrentEpisode: boolean,
  isFinished: boolean,
  shadowStyle?: ViewStyle,
) => ({
  className: `rounded-2xl border p-3 ${
    isCurrentEpisode
      ? "bg-surface-card"
      : isFinished
        ? "bg-surface-raised"
        : "bg-surface-card"
  }`,
  style: isCurrentEpisode
    ? [shadowStyle, STYLE_BORDER_DEFAULT, STYLE_CURRENT_EPISODE_CARD].filter(
        Boolean,
      )
    : [shadowStyle, STYLE_BORDER_SUBTLE].filter(Boolean),
});
