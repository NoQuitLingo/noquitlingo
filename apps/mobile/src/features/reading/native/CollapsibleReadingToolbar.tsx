import { useEffect, type ReactNode } from "react";
import { StyleSheet } from "react-native";
import Animated, {
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { useMobileTheme } from "../../../theme/mobileThemeContext";

/** Slide only chrome. The list's viewport and content inset never depend on
 * hidden, so FlatList has nothing to re-anchor during the animation. */
export function CollapsibleReadingToolbar({
  hidden,
  height,
  onHeightChange,
  children,
}: {
  hidden: boolean;
  height: number;
  onHeightChange: (height: number) => void;
  children: ReactNode;
}) {
  const { colors } = useMobileTheme();
  const progress = useSharedValue(hidden ? 1 : 0);
  useEffect(() => {
    progress.value = withTiming(hidden ? 1 : 0, {
      duration: 200,
      reduceMotion: ReduceMotion.System,
    });
  }, [hidden, progress]);
  const motion = useAnimatedStyle(() => ({
    transform: [{ translateY: -height * progress.value }],
  }));
  return (
    <Animated.View
      testID="reading-collapsible-toolbar"
      style={[
        styles.overlay,
        { backgroundColor: colors.surface.canvas },
        motion,
      ]}
      onLayout={(event) => onHeightChange(event.nativeEvent.layout.height)}
      pointerEvents={hidden ? "none" : "auto"}
      accessibilityElementsHidden={hidden}
      importantForAccessibility={hidden ? "no-hide-descendants" : "auto"}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 60 },
});
