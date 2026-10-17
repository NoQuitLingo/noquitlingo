import { useEffect } from "react";
import { AppState, StyleSheet } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { motionTokens } from "../../styles/tokens";
import { MobileLibraryCoverSkeleton } from "./MobileLibraryGridSkeleton";

const squareCoverStyle = { aspectRatio: 1 };

/** Keep this inside the artwork plane, below badges and outside metadata. */
export function MobileLibraryCoverPlaceholder({
  ready,
  square = false,
  testID = "mobile-library-cover-placeholder",
}: {
  ready: boolean;
  square?: boolean;
  testID?: string;
}) {
  const opacity = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

  useEffect(() => {
    if (!ready) return;
    opacity.value = withTiming(0, {
      duration: motionTokens.duration.standard,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    });
    const subscription = AppState.addEventListener("change", () => {
      // Fabric can restore initial native props after background retention.
      cancelAnimation(opacity);
      opacity.value = 0;
    });
    return () => {
      subscription.remove();
      cancelAnimation(opacity);
    };
  }, [opacity, ready]);

  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, animatedStyle]}
      testID={testID}
    >
      <MobileLibraryCoverSkeleton
        style={square ? squareCoverStyle : undefined}
      />
    </Animated.View>
  );
}
