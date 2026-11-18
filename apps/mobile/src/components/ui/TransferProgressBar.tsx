import { I18nManager, StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";
import { useMobileTheme } from "../../theme/mobileThemeContext";
import { useSmoothedProgress } from "./useSmoothedProgress";

export function TransferProgressBar({
  progress,
  testID,
}: {
  progress: number;
  testID?: string;
}) {
  const { colors } = useMobileTheme();
  const displayed = useSmoothedProgress(progress);
  const fill = useAnimatedStyle(() => ({
    transform: [{ scaleX: displayed.value }],
  }));
  return (
    <View
      testID={testID}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.track, { backgroundColor: colors.surface.raised }]}
    >
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          {
            backgroundColor: colors.action.primaryBg,
            transformOrigin: I18nManager.isRTL ? "right" : "left",
          },
          fill,
        ]}
      />
    </View>
  );
}
const styles = StyleSheet.create({
  track: { height: 3, overflow: "hidden", borderRadius: 999 },
});
