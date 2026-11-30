import { Text, View } from "react-native";
import { useI18n } from "@lumoralingo/i18n/react";

import { usePodcastStyles } from "../../components/podcast/podcastStyles";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import {
  getMobileLiveCaptionDisplay,
  type MobileLiveCaptionState,
} from "./liveCaptions";

export function PodcastLiveCaptionStage({
  episodeTitle,
  liveCaptions,
}: {
  episodeTitle: string;
  liveCaptions: Pick<
    MobileLiveCaptionState,
    "status" | "partialText" | "recentSegments"
  >;
}) {
  const { STYLE_BORDER_DEFAULT } = usePodcastStyles();
  const { t } = useI18n();
  const style = useThemedStyles(styles);
  const { contextSegments, currentCaption } = getMobileLiveCaptionDisplay(
    liveCaptions,
    t("podcast:player.liveCaptions.listening"),
  );

  return (
    <View
      className="mb-4 w-full flex-1 rounded-3xl border px-5 pt-2 pb-4"
      style={[STYLE_BORDER_DEFAULT, style.stage]}
    >
      <Text
        className="mb-4 text-center text-[10px] font-bold uppercase tracking-widest"
        style={style.mutedText}
      >
        {t("podcast:player.liveCaptions.status", {
          status: t(
            `podcast:player.liveCaptions.statuses.${liveCaptions.status}`,
          ),
        })}
      </Text>
      <View className="flex-1 justify-end" style={style.viewport}>
        {contextSegments.map((segment, index) => (
          <Text
            key={`${segment}-${index}`}
            className="mb-2 text-center text-sm leading-5"
            style={style.mutedText}
          >
            {segment}
          </Text>
        ))}
        <Text
          className="text-center text-[22px] font-bold leading-8"
          style={style.currentText}
        >
          {currentCaption}
        </Text>
      </View>
      <Text
        className="mt-5 text-center text-xs"
        style={style.mutedText}
        numberOfLines={1}
      >
        {episodeTitle}
      </Text>
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  stage: {
    minHeight: 0,
    overflow: "hidden",
    backgroundColor: colors.text.primary,
  },
  viewport: { overflow: "hidden" },
  mutedText: { color: colors.text.inverse, opacity: 0.7 },
  currentText: { color: colors.text.inverse },
}));
