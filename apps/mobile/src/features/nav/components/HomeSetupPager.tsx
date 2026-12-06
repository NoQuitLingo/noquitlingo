import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type ReactNode,
} from "react";
import {
  I18nManager,
  StyleSheet,
  useWindowDimensions,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  Easing,
  measure,
  ReduceMotion,
  useAnimatedStyle,
  withTiming,
  type AnimatedRef,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import type { HomeSetupStep } from "../useHomeSetup";

export type SetupPage = Exclude<HomeSetupStep, "intro">;
const pages: readonly SetupPage[] = ["book", "podcasts", "ai-consent"];
const stepFade = {
  duration: 180,
  easing: Easing.out(Easing.quad),
  reduceMotion: ReduceMotion.System,
};

export function HomeSetupPager({
  step,
  totalSteps,
  canSwipe,
  swipeExclusion,
  onStep,
  header,
  content,
}: {
  step: SetupPage;
  totalSteps: 2 | 3;
  canSwipe: boolean;
  swipeExclusion?: AnimatedRef<View>;
  onStep: (step: SetupPage) => void;
  header: ReactNode;
  content: Record<SetupPage, ReactNode>;
}) {
  const direction = I18nManager.isRTL ? -1 : 1;
  const { width } = useWindowDimensions();
  const releaseDistance = Math.min(width * 0.72, 320) * 0.24;
  const acceptSwipe = useRef<((from: SetupPage, delta: number) => void) | null>(
    null,
  );
  useLayoutEffect(() => {
    acceptSwipe.current = (from, delta) => {
      if (!canSwipe || step !== from) return;
      const index = pages.indexOf(step) + delta;
      const next = pages[index];
      if (next && index < totalSteps) onStep(next);
    };
    return () => {
      acceptSwipe.current = null;
    };
  }, [canSwipe, onStep, step, totalSteps]);
  const selectOnRelease = useCallback((from: SetupPage, delta: number) => {
    acceptSwipe.current?.(from, delta);
  }, []);

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .withTestId("mobile-home-setup-swipe")
        .activeOffsetX([-12, 12])
        .failOffsetY([-16, 16])
        .maxPointers(1)
        .onTouchesDown((event, manager) => {
          if (!canSwipe) {
            manager.fail();
            return;
          }
          const touch = event.allTouches[0];
          if (!touch || !swipeExclusion?.()) return;
          const bounds = measure(swipeExclusion);
          if (
            bounds &&
            touch.absoluteX >= bounds.pageX &&
            touch.absoluteX <= bounds.pageX + bounds.width &&
            touch.absoluteY >= bounds.pageY &&
            touch.absoluteY <= bounds.pageY + bounds.height
          ) {
            // The search input and filter strip own horizontal gestures here.
            manager.fail();
          }
        })
        .onEnd(({ translationX, velocityX }, success) => {
          if (!success || !canSwipe) return;
          const travel = -direction * translationX;
          const fling = -direction * velocityX;
          if (
            Math.abs(travel) >= releaseDistance ||
            (Math.abs(travel) > 12 && Math.sign(travel) * fling > 550)
          ) {
            scheduleOnRN(selectOnRelease, step, Math.sign(travel));
          }
        }),
    [
      canSwipe,
      direction,
      releaseDistance,
      selectOnRelease,
      step,
      swipeExclusion,
    ],
  );

  return (
    <GestureDetector gesture={gesture} touchAction="pan-y">
      <View collapsable={false} style={styles.fill} testID="mobile-home-setup">
        {header}
        <View style={styles.fill}>
          {pages.slice(0, totalSteps).map((page) => (
            <StepPanel key={page} visible={page === step}>
              {content[page]}
            </StepPanel>
          ))}
        </View>
      </View>
    </GestureDetector>
  );
}

function StepPanel({
  visible,
  children,
}: {
  visible: boolean;
  children: ReactNode;
}) {
  const fadeStyle = useAnimatedStyle(() => ({
    // The inactive panel is out of layout. Seed its entrance above zero so
    // changing steps doesn't flash an empty body before the fade.
    opacity: visible ? withTiming(1, stepFade) : 0.35,
  }));

  return (
    <Animated.View
      style={[StyleSheet.absoluteFill, !visible && styles.hidden, fadeStyle]}
      accessibilityElementsHidden={!visible}
      importantForAccessibility={visible ? "auto" : "no-hide-descendants"}
      pointerEvents={visible ? "auto" : "none"}
    >
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  // Retain local step state without exposing inactive panels at the same position.
  hidden: { display: "none" },
});
