import { useRef } from "react";
import {
  ScrollView,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { ChromeText as Text } from "../../components/ui/ChromeText";
import { useI18n } from "@noquitlingo/i18n/react";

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
  const viewport = useRef<ScrollView>(null);
  const following = useRef(true);
  const followLatest = () => {
    if (following.current) viewport.current?.scrollToEnd({ animated: false });
  };
  const checkPosition = ({
    nativeEvent,
  }: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentSize, contentOffset, layoutMeasurement } = nativeEvent;
    following.current =
      contentSize.height - contentOffset.y - layoutMeasurement.height <= 8;
  };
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
        maxFontSizeMultiplier={1.7}
        numberOfLines={2}
      >
        {t("podcast:player.liveCaptions.status", {
          status: t(
            `podcast:player.liveCaptions.statuses.${liveCaptions.status}`,
          ),
        })}
      </Text>
      <ScrollView
        ref={viewport}
        style={style.viewport}
        contentContainerStyle={style.captions}
        contentInsetAdjustmentBehavior="never"
        scrollsToTop={false}
        onLayout={followLatest}
        onContentSizeChange={followLatest}
        onScrollBeginDrag={() => {
          following.current = false;
        }}
        onScrollEndDrag={checkPosition}
        onMomentumScrollEnd={checkPosition}
      >
        {contextSegments.map((segment, index) => (
          <Text
            key={`${segment}-${index}`}
            className="mb-2 text-center text-sm leading-5"
            style={style.mutedText}
            maxFontSizeMultiplier={2}
          >
            {segment}
          </Text>
        ))}
        <Text
          className="text-center text-[22px] font-bold leading-8"
          style={style.currentText}
          maxFontSizeMultiplier={2}
        >
          {currentCaption}
        </Text>
      </ScrollView>
      <Text
        className="mt-5 text-center text-xs"
        style={style.mutedText}
        maxFontSizeMultiplier={1.7}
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
  viewport: { flex: 1, minHeight: 0 },
  captions: { flexGrow: 1, justifyContent: "flex-end" },
  mutedText: { color: colors.text.inverse, opacity: 0.7 },
  currentText: { color: colors.text.inverse },
}));
