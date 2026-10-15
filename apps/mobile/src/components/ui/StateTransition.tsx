import { useEffect, useRef, type ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import Animated, { Keyframe, ReduceMotion } from "react-native-reanimated";

const stateFade = new Keyframe({
  0: { opacity: 0 },
  100: { opacity: 1 },
})
  .duration(120)
  .reduceMotion(ReduceMotion.System);

/** Animate an actual state change, not initial paint or ordinary data refreshes. */
export function StateTransition({
  stateKey,
  children,
  animate = true,
  style,
  testID,
}: {
  stateKey: string | number | boolean;
  children: ReactNode;
  animate?: boolean;
  style?: StyleProp<ViewStyle>;
  testID?: string;
}) {
  const previous = useRef(stateKey);
  const changed = previous.current !== stateKey;
  useEffect(() => {
    previous.current = stateKey;
  }, [stateKey]);
  return (
    <Animated.View
      key={String(stateKey)}
      entering={animate && changed ? stateFade : undefined}
      style={style}
      testID={testID}
    >
      {children}
    </Animated.View>
  );
}
