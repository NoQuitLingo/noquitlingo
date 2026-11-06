import { useEffect, useState } from "react";
import { AppState, StyleSheet } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";

import { scheduleOnRN } from "react-native-worklets";

import { motionTokens } from "../../styles/tokens";
import { CoverArtworkSkeleton } from "./CoverArtworkSkeleton";

/** Keep this inside the artwork plane, below badges and outside metadata. */
export function MobileLibraryCoverPlaceholder({
  ready,
  testID = "mobile-library-cover-placeholder",
}: {
  ready: boolean;
  testID?: string;
}) {
  const opacity = useSharedValue(1);
  const [dismissed, setDismissed] = useState(false);
  const animatedStyle = useAnimatedStyle(() => ({ opacity: opacity.value }));

  useEffect(() => {
    if (!ready) {
      opacity.value = 1;
      setDismissed(false);
      return;
    }
    if (dismissed) return;
    let active = true;
    const dismiss = () => {
      if (active) setDismissed(true);
    };
    const settle = () => {
      cancelAnimation(opacity);
      opacity.value = 0;
      dismiss();
    };
    if (AppState.currentState === "active") {
      opacity.value = withTiming(
        0,
        {
          duration: motionTokens.duration.standard,
          easing: Easing.out(Easing.cubic),
          reduceMotion: ReduceMotion.System,
        },
        (finished) => {
          if (finished) scheduleOnRN(dismiss);
        },
      );
    } else {
      settle();
    }
    const subscription = AppState.addEventListener("change", settle);
    return () => {
      active = false;
      subscription.remove();
      cancelAnimation(opacity);
    };
  }, [dismissed, opacity, ready]);

  // Retiring the native overlay is essential: a retained opacity-only layer
  // can cover decoded artwork again when Fabric restores native view props.
  if (ready && dismissed) return null;

  return (
    <Animated.View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, animatedStyle]}
      testID={testID}
    >
      <CoverArtworkSkeleton animated={!ready} />
    </Animated.View>
  );
}
