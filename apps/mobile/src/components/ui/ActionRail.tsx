import { useEffect, useMemo, useState } from "react";
import {
  AccessibilityInfo,
  Platform,
  ScrollView,
  StyleSheet,
  View,
  type ScrollViewProps,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  clamp,
  Easing,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withSequence,
  withSpring,
  withTiming,
  type SharedValue,
} from "react-native-reanimated";

type Props = Pick<
  ScrollViewProps,
  "children" | "contentContainerStyle" | "style" | "testID"
>;

const railProps = {
  horizontal: true,
  showsHorizontalScrollIndicator: false,
  // A nested Clip dictionary modal must receive Send on the first tap.
  keyboardShouldPersistTaps: "handled",
} as const;

export function ActionRail(props: Props) {
  const initiallyReduced = useReducedMotion();
  const [reducedMotion, setReducedMotion] = useState(initiallyReduced);
  useEffect(() => {
    let readIsCurrent = true;
    const listener = AccessibilityInfo.addEventListener(
      "reduceMotionChanged",
      (value) => {
        readIsCurrent = false;
        setReducedMotion(value);
      },
    );
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (readIsCurrent) setReducedMotion(value);
    });
    return () => {
      readIsCurrent = false;
      listener.remove();
    };
  }, []);
  if (Platform.OS === "android")
    return <AndroidActionRail {...props} reducedMotion={reducedMotion} />;
  return (
    <ScrollView
      {...props}
      {...railProps}
      bounces={!reducedMotion}
      alwaysBounceHorizontal={!reducedMotion}
      alwaysBounceVertical={false}
      directionalLockEnabled
      overScrollMode="never"
    />
  );
}

function settle(pull: SharedValue<number>, velocity: number, width: number) {
  "worklet";
  const extra = clamp(velocity * 0.055, -width / 2, width / 2);
  const back = withSpring(0, { duration: 400, dampingRatio: 1 });
  pull.set(
    Math.abs(extra) > 2 && extra * pull.get() >= 0
      ? withSequence(
          withTiming(pull.get() + extra, {
            duration: 75,
            easing: Easing.out(Easing.quad),
          }),
          back,
        )
      : back,
  );
}

// Android's EdgeEffect stretches (or glows) instead of moving the pills past
// the edge. Leave the actual scrolling, fling, focus and taps native; move
// only the unconsumed part of a drag or fling inside a stationary viewport.
function AndroidActionRail({
  style,
  reducedMotion,
  ...props
}: Props & { reducedMotion: boolean }) {
  const width = useSharedValue(0);
  const content = useSharedValue(0);
  const scrollX = useSharedValue(0);
  const origin = useSharedValue(0);
  const pull = useSharedValue(0);
  const fling = useSharedValue(0);
  const releasedAt = useSharedValue(0);

  useEffect(() => {
    if (reducedMotion) {
      cancelAnimation(pull);
      pull.set(0);
      fling.set(0);
    }
  }, [fling, pull, reducedMotion]);

  const onScroll = useAnimatedScrollHandler({
    onScroll: ({ contentOffset, contentSize, layoutMeasurement }) => {
      const x = contentOffset.x;
      scrollX.set(x);
      const end = Math.max(0, contentSize.width - layoutMeasurement.width);
      const v = fling.get();
      if ((v > 0 && x <= 0.5) || (v < 0 && x >= end - 0.5)) {
        fling.set(0);
        settle(
          pull,
          v * Math.exp(-(performance.now() - releasedAt.get()) / 300),
          layoutMeasurement.width,
        );
      }
    },
    onMomentumEnd: () => {
      fling.set(0);
    },
  });

  const gesture = useMemo(
    () =>
      Gesture.Simultaneous(
        // Keep a horizontal drag scrolling when the thumb drifts above or below the rail.
        Gesture.Native().shouldCancelWhenOutside(false),
        Gesture.Pan()
          .enabled(!reducedMotion)
          .activeOffsetX([-6, 6])
          .failOffsetY([-12, 12])
          .onBegin(() => {
            fling.set(0);
            cancelAnimation(pull);
            origin.set(scrollX.get() - pull.get());
          })
          .onUpdate(({ translationX }) => {
            const target = origin.get() - translationX;
            const end = Math.max(0, content.get() - width.get());
            pull.set(clamp(target, 0, end) - target);
          })
          .onFinalize(({ velocityX }, success) => {
            if (pull.get() !== 0) {
              settle(pull, success ? velocityX : 0, width.get());
            } else if (success) {
              // A flick can land at an edge after the finger has already lifted.
              fling.set(velocityX);
              releasedAt.set(performance.now());
            }
          }),
      ),
    [content, fling, origin, pull, reducedMotion, releasedAt, scrollX, width],
  );

  const edgeStyle = useAnimatedStyle(() => {
    const distance = pull.get() * 0.55;
    const translateX =
      distance / (1 + Math.abs(distance) / Math.max(1, width.get() / 2));
    return { transform: [{ translateX }] };
  });
  return (
    <View
      style={[style, styles.clip]}
      onLayout={({ nativeEvent }) => width.set(nativeEvent.layout.width)}
    >
      <GestureDetector gesture={gesture}>
        <Animated.ScrollView
          {...props}
          {...railProps}
          overScrollMode="never"
          onContentSizeChange={(w) => content.set(w)}
          onScroll={onScroll}
          scrollEventThrottle={16}
          style={edgeStyle}
        />
      </GestureDetector>
    </View>
  );
}

const styles = StyleSheet.create({ clip: { overflow: "hidden" } });
