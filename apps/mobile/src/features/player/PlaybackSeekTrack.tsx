import type { ComponentProps } from "react";
import { View } from "react-native";
import Reanimated from "react-native-reanimated";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";
import { rgbaToken } from "../../styles/tokens";

export const SEEK_THUMB_SIZE = 12;
type MotionStyle = ComponentProps<typeof Reanimated.View>["style"];

/** The Podcast rail, fill and thumb. The caller owns touch, timing and accessibility. */
export function PlaybackSeekTrack({
  testIDPrefix,
  trackTone,
  thumbTone,
  fillStyle,
  thumbStyle,
  nativeViewGeneration = 0,
}: {
  testIDPrefix: string;
  trackTone?: "primary" | "subtle";
  thumbTone?: "primary" | "foreground";
  fillStyle: MotionStyle;
  thumbStyle: MotionStyle;
  nativeViewGeneration?: number;
}) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.trackContainer}>
      <View
        testID={`${testIDPrefix}-track`}
        style={[
          themedStyles.track,
          trackTone === "subtle" ? themedStyles.subtleTrack : undefined,
        ]}
      >
        <Reanimated.View
          key={`fill-${nativeViewGeneration}`}
          testID={`${testIDPrefix}-fill`}
          style={[themedStyles.fill, fillStyle]}
        />
      </View>
      <Reanimated.View
        key={`thumb-${nativeViewGeneration}`}
        testID={`${testIDPrefix}-thumb`}
        style={[
          themedStyles.thumb,
          thumbTone === "foreground" ? themedStyles.foregroundThumb : undefined,
          thumbStyle,
        ]}
      />
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  trackContainer: {
    position: "relative",
    height: SEEK_THUMB_SIZE,
    justifyContent: "center",
  },
  track: {
    height: 6,
    overflow: "hidden",
    borderRadius: 999,
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.2),
  },
  subtleTrack: {
    backgroundColor: colors.surface.subtle,
  },
  fill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: 999,
    backgroundColor: colors.action.primaryBg,
  },
  thumb: {
    position: "absolute",
    top: 0,
    left: 0,
    width: SEEK_THUMB_SIZE,
    height: SEEK_THUMB_SIZE,
    borderRadius: SEEK_THUMB_SIZE / 2,
    backgroundColor: colors.action.primaryBg,
  },
  foregroundThumb: {
    backgroundColor: colors.text.primary,
  },
}));
