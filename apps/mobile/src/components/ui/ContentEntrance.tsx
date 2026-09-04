import { useMemo, type ReactNode } from "react";
import type { StyleProp, ViewStyle } from "react-native";
import Animated, {
  Easing,
  FadeInDown,
  ReduceMotion,
} from "react-native-reanimated";

import { motionTokens } from "../../styles/tokens";

const MAX_STAGGER_INDEX = 3;

type ContentEntranceProps = {
  animate?: boolean;
  children: ReactNode;
  index?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
};

function normalizeStaggerIndex(index: number) {
  if (!Number.isFinite(index)) return 0;
  return Math.min(Math.max(Math.trunc(index), 0), MAX_STAGGER_INDEX);
}

export function ContentEntrance({
  animate = true,
  children,
  index = 0,
  style,
  testID,
}: ContentEntranceProps) {
  const staggerIndex = normalizeStaggerIndex(index);
  const entering = useMemo(() => {
    if (!animate) return undefined;

    return FadeInDown.duration(motionTokens.duration.standard)
      .delay(staggerIndex * motionTokens.stagger.section)
      .easing(Easing.out(Easing.cubic))
      .withInitialValues({
        opacity: 0,
        transform: [{ translateY: motionTokens.distance.entrance }],
      })
      .reduceMotion(ReduceMotion.System);
  }, [animate, staggerIndex]);

  return (
    <Animated.View entering={entering} style={style} testID={testID}>
      {children}
    </Animated.View>
  );
}
