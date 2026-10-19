import { useId } from "react";
import { StyleSheet, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";

import { createThemedStyles } from "../../theme/mobileTheme";
import {
  useMobileTheme,
  useThemedStyles,
} from "../../theme/mobileThemeContext";

/** Artwork-only placeholder; the parent owns clipping and the display reveal. */
export function CoverArtworkSkeleton() {
  const gradientId = useId();
  const { colors } = useMobileTheme();
  const styles = useThemedStyles(skeletonStyles);

  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={styles.cover}
    >
      <Svg
        width="100%"
        height="100%"
        viewBox="0 0 100 100"
        preserveAspectRatio="none"
      >
        <Defs>
          <LinearGradient id={gradientId} x1="0" y1="0" x2="1" y2="1">
            <Stop
              offset="0"
              stopColor={colors.surface.inverse}
              stopOpacity={0.035}
            />
            <Stop
              offset="0.45"
              stopColor={colors.surface.raised}
              stopOpacity={0.95}
            />
            <Stop
              offset="0.62"
              stopColor={colors.surface.raised}
              stopOpacity={0.65}
            />
            <Stop
              offset="1"
              stopColor={colors.surface.inverse}
              stopOpacity={0.035}
            />
          </LinearGradient>
        </Defs>
        <Rect width="100" height="100" fill={`url(#${gradientId})`} />
      </Svg>
    </View>
  );
}

const skeletonStyles = createThemedStyles(({ colors }) => ({
  cover: {
    ...StyleSheet.absoluteFill,
    backgroundColor: colors.surface.subtle,
  },
}));
