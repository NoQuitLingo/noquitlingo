import { useEffect, type ReactNode } from "react";
import { AppState, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { motionTokens } from "../../styles/tokens";

/** Replay on navigation focus without remounting the rail or its cached images. */
export function NavigationContentEntrance({
  active,
  children,
  style,
}: {
  active: boolean;
  children: ReactNode;
  style?: StyleProp<ViewStyle>;
}) {
  // Fabric may restore the initial native props after background retention.
  // A decorative entrance must never make that fallback invisible.
  const progress = useSharedValue(1);
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      {
        translateY: ((1 - progress.value) * motionTokens.distance.entrance) / 2,
      },
    ],
  }));

  useEffect(() => {
    const settle = () => {
      cancelAnimation(progress);
      progress.value = 1;
    };
    // App foregrounding does not necessarily emit navigation focus again.
    // Finish interrupted motion rather than replaying it or remounting content.
    const subscription = AppState.addEventListener("change", settle);

    if (active && AppState.currentState === "active") {
      progress.value = 0;
      progress.value = withTiming(1, {
        duration: motionTokens.duration.standard,
        easing: Easing.out(Easing.cubic),
        reduceMotion: ReduceMotion.System,
      });
    } else {
      settle();
    }
    return () => {
      subscription.remove();
      settle();
    };
  }, [active, progress]);

  return (
    <Animated.View style={[style, animatedStyle]}>{children}</Animated.View>
  );
}
