import { useEffect, type ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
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
  const progress = useSharedValue(0);
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      {
        translateY: ((1 - progress.value) * motionTokens.distance.entrance) / 2,
      },
    ],
  }));

  useEffect(() => {
    if (!active) {
      progress.value = 0;
      return;
    }
    progress.value = withTiming(1, {
      duration: motionTokens.duration.standard,
      easing: Easing.out(Easing.cubic),
      reduceMotion: ReduceMotion.System,
    });
    return () => cancelAnimation(progress);
  }, [active, progress]);

  return (
    <Animated.View style={[style, animatedStyle]}>{children}</Animated.View>
  );
}
