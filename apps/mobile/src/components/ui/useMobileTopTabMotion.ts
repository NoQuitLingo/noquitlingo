import { useCallback, useLayoutEffect, useMemo, useRef } from "react";
import {
  Gesture,
  type NativeGesture,
  type PanGesture,
} from "react-native-gesture-handler";
import {
  cancelAnimation,
  runOnUI,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

const SPRING = {
  damping: 32,
  stiffness: 300,
  mass: 1,
  overshootClamping: true,
};
const SWIPE_FRACTION = 0.3;
const FLING_VELOCITY = 400;

/** One UI-thread position owns dragging, spring settling, and tab chrome.
 * React acknowledges completed swipes; it never drives motion back to a stale tab. */
export function useMobileTopTabMotion({
  initialIndex,
  width,
  pageCount,
  relativeTrack = false,
  reducedMotion,
  onSettled,
  onCommitted,
  onTouchesDown,
  gestureTestID,
  parentScrollGesture,
}: {
  initialIndex: number;
  width: number;
  pageCount: number;
  relativeTrack?: boolean;
  reducedMotion: boolean;
  onSettled: (index: number) => void;
  /** Optional work to overlap with settling after a deliberate page commit. */
  onCommitted?: (index: number) => void;
  onTouchesDown?: Parameters<PanGesture["onTouchesDown"]>[0];
  gestureTestID?: string;
  /** Prevent an enclosing vertical scroller from stealing a page swipe. */
  parentScrollGesture?: NativeGesture;
}) {
  const position = useSharedValue(initialIndex);
  const target = useSharedValue(initialIndex);
  const generation = useSharedValue(0);
  const intent = useSharedValue(0);
  const dragging = useSharedValue(false);
  const dragOrigin = useSharedValue(initialIndex);
  const notify = useSharedValue(false);
  const latest = useRef({ onSettled, onCommitted });
  const hasCommitCallback = Boolean(onCommitted);
  const mounted = useRef(true);
  const requestedIntent = useRef(0);
  useLayoutEffect(() => {
    latest.current = { onSettled, onCommitted };
  }, [onSettled, onCommitted]);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      runOnUI(() => {
        "worklet";
        generation.value += 1;
        cancelAnimation(position);
      })();
    };
  }, [generation, position]);

  const acknowledge = useCallback(
    (index: number, version: number, request: number) => {
      if (
        mounted.current &&
        version === generation.value &&
        request === requestedIntent.current
      )
        latest.current.onSettled(index);
    },
    [generation],
  );
  const commit = useCallback(
    (index: number, version: number, request: number) => {
      if (
        mounted.current &&
        version === generation.value &&
        request === requestedIntent.current
      )
        latest.current.onCommitted?.(index);
    },
    [generation],
  );
  const settle = useCallback(
    (index: number, velocity = 0, animated = true, committed = false) => {
      "worklet";
      target.value = index;
      const version = generation.value;
      const request = intent.value;
      const publish = notify.value;
      if (committed && hasCommitCallback)
        scheduleOnRN(commit, index, version, request);
      if (!animated || reducedMotion) {
        position.value = index;
        if (publish) scheduleOnRN(acknowledge, index, version, request);
        return;
      }
      position.value = withSpring(
        index,
        { ...SPRING, velocity },
        (finished) => {
          if (finished && publish && version === generation.value)
            scheduleOnRN(acknowledge, index, version, request);
        },
      );
    },
    [
      acknowledge,
      commit,
      generation,
      hasCommitCallback,
      intent,
      notify,
      position,
      reducedMotion,
      target,
    ],
  );
  const requestPage = useCallback(
    (index: number, animated: boolean, notifyOnSettled = false) => {
      const request = ++requestedIntent.current;
      runOnUI(() => {
        "worklet";
        generation.value += 1;
        intent.value = request;
        dragging.value = false;
        notify.value = notifyOnSettled;
        cancelAnimation(position);
        settle(index, 0, animated, true);
      })();
    },
    [dragging, generation, intent, notify, position, settle],
  );

  // A percentage track resizes without React. Retain its recognizer and
  // page trees; only the gesture coordinate system needs the new width.
  const gestureWidth = useSharedValue(width);
  const resize = useCallback((next: number) => {
    if (next <= 0) return;
    runOnUI(() => {
      "worklet";
      if (gestureWidth.value === next) return;
      gestureWidth.value = next;
      generation.value += 1;
      dragging.value = false;
      cancelAnimation(position);
      // Preserve an unacknowledged native destination through rotation/resizing.
      settle(target.value, 0, false);
    })();
  }, [dragging, generation, gestureWidth, position, settle, target]);
  useLayoutEffect(() => {
    if (!relativeTrack) resize(width);
  }, [relativeTrack, resize, width]);

  const gesture = useMemo(
    () =>
      Gesture.Pan()
        .withTestId(gestureTestID ?? "mobile-top-tab-swipe")
        .activeOffsetX([-10, 10])
        .failOffsetY([-10, 10])
        .maxPointers(1)
        .enabled(pageCount > 1 && width > 0)
        .blocksExternalGesture(
          ...(parentScrollGesture ? [parentScrollGesture] : []),
        )
        .onTouchesDown((event, manager) => {
          onTouchesDown?.(event, manager);
        })
        .onStart(() => {
          generation.value += 1;
          cancelAnimation(position);
          dragOrigin.value = position.value;
          target.value = Math.round(position.value);
          notify.value = true;
          dragging.value = true;
        })
        .onUpdate((event) => {
          if (!dragging.value) return;
          position.value = Math.max(
            0,
            Math.min(
              pageCount - 1,
              dragOrigin.value - event.translationX / gestureWidth.value,
            ),
          );
        })
        .onEnd((event, success) => {
          if (!dragging.value || !success) return;
          dragging.value = false;
          const distance = position.value - dragOrigin.value;
          const velocity = -event.velocityX;
          const origin = Math.round(dragOrigin.value);
          // Resolve a fling from the release position, not just its sign relative
          // to the original page. Reversing a partial drag should return to that
          // page rather than skip all the way across it to its other neighbor.
          const destination =
            Math.abs(velocity) >= FLING_VELOCITY
              ? velocity > 0
                ? Math.floor(position.value) + 1
                : Math.ceil(position.value) - 1
              : origin +
                (Math.abs(distance) >= SWIPE_FRACTION
                  ? Math.sign(distance)
                  : 0);
          const index = Math.max(
            0,
            origin - 1,
            Math.min(pageCount - 1, origin + 1, destination),
          );
          settle(index, velocity / gestureWidth.value, true, true);
        })
        .onFinalize(() => {
          if (!dragging.value) return;
          dragging.value = false;
          settle(target.value);
        }),
    [
      dragOrigin,
      dragging,
      generation,
      gestureTestID,
      notify,
      onTouchesDown,
      pageCount,
      parentScrollGesture,
      position,
      settle,
      target,
      gestureWidth,
      width,
    ],
  );
  const animatedStyle = useAnimatedStyle(() => ({
    transform: [{
      translateX: relativeTrack
        ? `${(-100 * position.value) / Math.max(1, pageCount)}%` as const
        : -position.value * width,
    }],
  }));
  return { position, requestPage, gesture, animatedStyle, resize };
}
