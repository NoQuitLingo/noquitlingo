import type { ComponentProps } from "react";
import { View } from "react-native";
import Reanimated from "react-native-reanimated";
import { createThemedStyles } from "../../theme/mobileTheme";
import { useThemedStyles } from "../../theme/mobileThemeContext";

export const SEEK_THUMB_SIZE = 12;
const FILL_HEIGHT = 4;
type MotionStyle = ComponentProps<typeof Reanimated.View>["style"];

/** Shared playback visuals. The caller owns touch, timing and accessibility. */
export function PlaybackSeekTrack({
  testIDPrefix,
  fillStyle,
  thumbStyle,
  nativeViewGeneration = 0,
}: {
  testIDPrefix: string;
  fillStyle: MotionStyle;
  thumbStyle: MotionStyle;
  nativeViewGeneration?: number;
}) {
  const themedStyles = useThemedStyles(styles);
  return (
    <View style={themedStyles.trackContainer}>
      <View testID={`${testIDPrefix}-track`} style={themedStyles.track} />
      <View style={themedStyles.fillClip}>
        <Reanimated.View
          key={`fill-${nativeViewGeneration}`}
          testID={`${testIDPrefix}-fill`}
          style={[themedStyles.fill, fillStyle]}
        />
      </View>
      <Reanimated.View
        key={`thumb-${nativeViewGeneration}`}
        testID={`${testIDPrefix}-thumb`}
        style={[themedStyles.thumb, thumbStyle]}
      />
    </View>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  trackContainer: {
    // Time and gesture X both increase from the physical left, also in RTL.
    direction: "ltr",
    position: "relative",
    height: SEEK_THUMB_SIZE,
    justifyContent: "center",
  },
  track: {
    height: 3,
    borderRadius: 999,
    backgroundColor: colors.border.default,
  },
  // Clip the translated fill independently of the thinner unplayed line.
  fillClip: {
    position: "absolute",
    top: (SEEK_THUMB_SIZE - FILL_HEIGHT) / 2,
    left: 0,
    right: 0,
    overflow: "hidden",
    borderRadius: 999,
  },
  fill: {
    height: FILL_HEIGHT,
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
}));
