import { useCallback, useEffect, useMemo, useRef } from "react";
import { Gesture } from "react-native-gesture-handler";
import {
  cancelAnimation,
  ReduceMotion,
  useAnimatedScrollHandler,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import {
  getPullProgress,
  PULL_COMMIT_DURATION,
  PULL_RESET_DURATION,
} from "../../components/pullProgressMotion";
import { playMobileHaptic } from "../../lib/mobileHaptics";

const GESTURE_ACTIVATION_DISTANCE = 6;
const VERTICAL_DOMINANCE = 1.5;

/** Reading's pull progress, mirrored at Home's top edge. Frame work stays on
 * UI; only readiness feedback and a committed release cross to RN. */
export function useHomeLookupPull({
  enabled,
  onOpen,
}: {
  enabled: boolean;
  onOpen: () => void;
}) {
  const reducedMotion = useReducedMotion();
  const pullProgress = useSharedValue(0);
  const scrollY = useSharedValue(0);
  const startX = useSharedValue(0);
  const startY = useSharedValue(0);
  const admitted = useSharedValue(false);
  const acknowledged = useSharedValue(false);
  const entering = useSharedValue(false);
  const committed = useRef(false);
  const lifetime = useMemo(() => ({ current: false }), [enabled, onOpen]);
  const acknowledge = useCallback(() => {
    if (enabled && lifetime.current && !committed.current)
      playMobileHaptic("gesture");
  }, [enabled, lifetime]);
  const open = useCallback(() => {
    if (!enabled || !lifetime.current || committed.current) return;
    committed.current = true;
    entering.set(true);
    onOpen();
  }, [enabled, entering, lifetime, onOpen]);
  useEffect(() => {
    lifetime.current = enabled;
    committed.current = !enabled;
    entering.set(!enabled);
    admitted.set(false);
    acknowledged.set(false);
    cancelAnimation(pullProgress);
    pullProgress.set(0);
    return () => {
      lifetime.current = false;
      committed.current = true;
      entering.set(true);
      admitted.set(false);
      cancelAnimation(pullProgress);
      pullProgress.set(0);
    };
  }, [acknowledged, admitted, enabled, entering, lifetime, pullProgress]);
  const onScroll = useAnimatedScrollHandler((event) => {
    scrollY.set(
      Math.max(0, event.contentOffset.y + (event.contentInset?.top ?? 0)),
    );
  });
  const gesture = useMemo(() => {
    const pan = Gesture.Pan()
      .withTestId("home-lookup-pull")
      .enabled(enabled)
      .maxPointers(1)
      .manualActivation(true)
      .onTouchesDown((event, manager) => {
        const touch = event.allTouches[0];
        const allowed =
          enabled &&
          !entering.get() &&
          scrollY.get() <= 1 &&
          event.numberOfTouches === 1 &&
          Boolean(touch);
        admitted.set(allowed);
        if (!allowed) {
          manager.fail();
          return;
        }
        cancelAnimation(pullProgress);
        pullProgress.set(0);
        acknowledged.set(false);
        startX.set(touch.absoluteX);
        startY.set(touch.absoluteY);
      })
      .onTouchesMove((event, manager) => {
        const touch = event.allTouches[0];
        if (!admitted.get() || event.numberOfTouches !== 1 || !touch) {
          admitted.set(false);
          manager.fail();
          return;
        }
        const dx = Math.abs(touch.absoluteX - startX.get());
        const dy = touch.absoluteY - startY.get();
        // Admission is frozen at touchdown. Reaching the top during a normal
        // scroll cannot turn that same touch stream into a lookup command.
        if (dy < -8 || (dx > 8 && dx >= Math.abs(dy))) {
          admitted.set(false);
          manager.fail();
          return;
        }
        if (dy >= GESTURE_ACTIVATION_DISTANCE && dy > dx * VERTICAL_DOMINANCE)
          manager.activate();
      })
      .onUpdate((event) => {
        if (!admitted.get() || entering.get()) return;
        const distance = Math.max(0, event.translationY);
        const progress =
          distance > Math.abs(event.translationX) * VERTICAL_DOMINANCE
            ? getPullProgress(distance)
            : 0;
        pullProgress.set(progress);
        if (progress >= 1 && !acknowledged.get()) {
          acknowledged.set(true);
          scheduleOnRN(acknowledge);
        }
      })
      .onEnd((event, success) => {
        if (
          success &&
          admitted.get() &&
          !entering.get() &&
          scrollY.get() <= 1 &&
          pullProgress.get() >= 1 &&
          event.translationY > Math.abs(event.translationX) * VERTICAL_DOMINANCE
        ) {
          entering.set(true);
          pullProgress.set(
            withTiming(1, {
              duration: PULL_COMMIT_DURATION,
              reduceMotion: ReduceMotion.System,
            }),
          );
          scheduleOnRN(open);
        }
      })
      .onFinalize(() => {
        admitted.set(false);
        // A committed circle stays full until navigation. Resetting it here
        // caused the old affordance to flash backwards while the route opened.
        if (!entering.get())
          pullProgress.set(
            withTiming(0, {
              duration: PULL_RESET_DURATION,
              reduceMotion: ReduceMotion.System,
            }),
          );
      });
    return Gesture.Simultaneous(Gesture.Native(), pan);
  }, [
    acknowledge,
    acknowledged,
    admitted,
    enabled,
    entering,
    open,
    pullProgress,
    scrollY,
    startX,
    startY,
  ]);
  return { gesture, onScroll, open, pullProgress, reducedMotion };
}
