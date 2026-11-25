import type { ViewProps } from "react-native";
import Animated, {
  Easing,
  FadeIn,
  LinearTransition,
  ReduceMotion,
} from "react-native-reanimated";

// Move the existing controls, never the audio owner or the review session.
const reflow = LinearTransition.duration(160)
  .easing(Easing.bezier(0.77, 0, 0.175, 1))
  .reduceMotion(ReduceMotion.System);
const reveal = FadeIn.duration(140).reduceMotion(ReduceMotion.System);
export function TaskBlock(props: ViewProps) {
  return <Animated.View {...props} collapsable={false} layout={reflow} />;
}
export function ReaderFrame(props: ViewProps) {
  return <Animated.View {...props} entering={reveal} />;
}
