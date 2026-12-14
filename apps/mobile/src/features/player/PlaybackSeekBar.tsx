import { playMobileHaptic } from "../../lib/mobileHaptics";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AppState,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import {
  cancelAnimation,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { PlaybackSeekTrack, SEEK_THUMB_SIZE } from "./PlaybackSeekTrack";

const POSITION_SYNC_DURATION_MS = 220;

const clampUnit = (value: number) => {
  "worklet";
  return Math.max(0, Math.min(1, value));
};

type PlaybackSeekBarProps = {
  accessibilityLabel: string;
  disabled?: boolean;
  durationMillis: number;
  livePositionMillis?: SharedValue<number>;
  onSeek: (millis: number) => void | Promise<void>;
  positionMillis: number;
  syncBlocked?: boolean;
  testIDPrefix: string;
};

/**
 * Keeps drag preview and playback-position motion on the UI runtime, then
 * crosses to the RN runtime exactly once to commit a completed seek.
 */
export function PlaybackSeekBar({
  accessibilityLabel,
  disabled = false,
  durationMillis,
  livePositionMillis,
  onSeek,
  positionMillis,
  syncBlocked: isExternalSyncBlocked = false,
  testIDPrefix,
}: PlaybackSeekBarProps) {
  // Some playback owners use 1 ms as the unknown-duration sentinel.
  const hasDuration = Number.isFinite(durationMillis) && durationMillis > 1;
  const trackWidth = useSharedValue(0);
  const progress = useSharedValue(
    hasDuration ? clampUnit(positionMillis / durationMillis) : 0,
  );
  const hasSyncedProgress = useSharedValue(false);
  const isDragging = useSharedValue(false);
  const isSeekPending = useSharedValue(false);
  const hasCommittedSeekPreview = useSharedValue(false);
  const syncedPositionMillis = useSharedValue(positionMillis);
  const canSeek = !disabled && hasDuration;
  const usesLivePosition = livePositionMillis !== undefined;
  const [nativeViewGeneration, setNativeViewGeneration] = useState(0);

  useEffect(() => {
    let previousState = AppState.currentState;
    const subscription = AppState.addEventListener("change", (nextState) => {
      if (nextState === "active" && previousState !== "active") {
        // Reanimated can evict idle native props before its JS settled-style
        // handoff while suspended. Rebind only the animated views so React's
        // initial styles read the current shared values, even while paused.
        setNativeViewGeneration((generation) => generation + 1);
      }
      previousState = nextState;
    });
    return () => subscription.remove();
  }, []);

  const commitSeek = useCallback(
    async (millis: number) => {
      try {
        const previousPosition =
          livePositionMillis?.value ?? syncedPositionMillis.value;
        await onSeek(millis);
        if (Math.abs(millis - previousPosition) > 1)
          playMobileHaptic("selection");
        if (!livePositionMillis) {
          syncedPositionMillis.value = millis;
        }
      } finally {
        isSeekPending.value = false;
      }
    },
    [isSeekPending, livePositionMillis, onSeek, syncedPositionMillis],
  );

  useEffect(() => {
    if (!livePositionMillis) {
      syncedPositionMillis.value = positionMillis;
    }
  }, [livePositionMillis, positionMillis, syncedPositionMillis]);

  useAnimatedReaction(
    () => {
      const nextPosition =
        livePositionMillis?.value ?? syncedPositionMillis.value;
      // Podcast position props are already authoritative during startup
      // buffering, so only preserve the external block after a local seek.
      // A live UI-thread position stream (audiobook) keeps its existing block.
      const shouldHoldExternalSync =
        isExternalSyncBlocked &&
        (usesLivePosition || hasCommittedSeekPreview.value);
      return {
        hasDuration,
        progress: hasDuration ? clampUnit(nextPosition / durationMillis) : 0,
        syncBlocked:
          hasDuration &&
          (isDragging.value || isSeekPending.value || shouldHoldExternalSync),
      };
    },
    (next, previous) => {
      if (
        next.syncBlocked ||
        (next.hasDuration === previous?.hasDuration &&
          next.progress === previous.progress &&
          next.syncBlocked === previous.syncBlocked)
      ) {
        return;
      }
      hasCommittedSeekPreview.value = false;
      // Resume is an initial placement, not motion from a placeholder.
      progress.value =
        next.hasDuration && hasSyncedProgress.value
          ? withTiming(next.progress, { duration: POSITION_SYNC_DURATION_MS })
          : next.progress;
      hasSyncedProgress.value = next.hasDuration;
    },
  );

  const seekGesture = useMemo(() => {
    const seekAt = (x: number) => {
      "worklet";
      if (!canSeek || isSeekPending.value || trackWidth.value <= 0) return;
      cancelAnimation(progress);
      const nextProgress = clampUnit(x / trackWidth.value);
      progress.value = nextProgress;
      hasCommittedSeekPreview.value = true;
      isSeekPending.value = true;
      scheduleOnRN(commitSeek, Math.round(nextProgress * durationMillis));
    };

    const pan = Gesture.Pan()
      .enabled(canSeek)
      .minDistance(0)
      .shouldCancelWhenOutside(false)
      .onStart((event) => {
        if (!canSeek || isSeekPending.value || trackWidth.value <= 0) return;
        cancelAnimation(progress);
        hasCommittedSeekPreview.value = false;
        isDragging.value = true;
        progress.value = clampUnit(event.x / trackWidth.value);
      })
      .onUpdate((event) => {
        if (!isDragging.value || trackWidth.value <= 0) return;
        progress.value = clampUnit(event.x / trackWidth.value);
      })
      .onEnd((event, success) => {
        if (success && isDragging.value) seekAt(event.x);
      })
      .onFinalize((_event, success) => {
        if (!isDragging.value) return;
        isDragging.value = false;
        if (success || !hasDuration) return;
        const nextPosition =
          livePositionMillis?.value ?? syncedPositionMillis.value;
        progress.value = withTiming(clampUnit(nextPosition / durationMillis), {
          duration: POSITION_SYNC_DURATION_MS,
        });
      });

    // A stationary tap never activates the pan on Android. Only the winning
    // recognizer commits a seek; a canceled pan only restores its own preview.
    const tap = Gesture.Tap()
      .enabled(canSeek)
      .onEnd((event, success) => {
        if (success) seekAt(event.x);
      });
    return Gesture.Race(pan, tap);
  }, [
    canSeek,
    commitSeek,
    durationMillis,
    hasCommittedSeekPreview,
    hasDuration,
    isDragging,
    isSeekPending,
    livePositionMillis,
    progress,
    syncedPositionMillis,
    trackWidth,
  ]);

  // A flex-sized fill can resize before onLayout updates the thumb. Keep
  // both on the same measured track during a panel change. Only this style
  // depends on layout; position updates remain transform-only.
  const fillBounds = useAnimatedStyle(() => ({ width: trackWidth.value }));
  const fillStyle = useAnimatedStyle(() => {
    const width = Math.max(trackWidth.value, 0);
    return {
      // The full-width fill moves inside its own clip.
      // Hide it until layout is known; translateX=0 at width 0 would
      // otherwise flash a completely filled black track during startup.
      opacity: width > 0 ? 1 : 0,
      transform: [{ translateX: -(1 - progress.value) * width }],
    };
  });

  const thumbStyle = useAnimatedStyle(() => {
    const width = Math.max(trackWidth.value, 0);
    const maxThumbOffset = Math.max(0, width - SEEK_THUMB_SIZE);
    return {
      // Zero can be placed without a measurement. A resumed thumb cannot:
      // painting it at translateX=0 would briefly show a false rewind.
      opacity: hasDuration && (width > 0 || progress.value === 0) ? 1 : 0,
      transform: [
        {
          translateX: Math.max(
            0,
            Math.min(
              maxThumbOffset,
              progress.value * width - SEEK_THUMB_SIZE / 2,
            ),
          ),
        },
        { scale: isDragging.value ? 1.2 : 1 },
      ] as const,
    };
  });

  const handleLayout = (event: LayoutChangeEvent) => {
    trackWidth.value = Math.max(0, event.nativeEvent.layout.width);
  };

  return (
    <GestureDetector gesture={seekGesture}>
      <View
        testID={`${testIDPrefix}-touch-target`}
        accessible
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="adjustable"
        accessibilityActions={canSeek ? [{ name: "increment" }, { name: "decrement" }] : []}
        onAccessibilityAction={({ nativeEvent: { actionName } }) => {
          if (!canSeek || isDragging.value || isSeekPending.value ||
              (actionName !== "increment" && actionName !== "decrement")) return;
          const current = livePositionMillis?.value ?? syncedPositionMillis.value;
          const step = actionName === "increment" ? 10000 : -10000;
          const next = Math.max(0, Math.min(durationMillis, current + step));
          if (next === current) return;
          isSeekPending.value = true;
          hasCommittedSeekPreview.value = true;
          progress.value = next / durationMillis;
          void commitSeek(next);
        }}
        accessibilityState={{ disabled: !canSeek }}
        accessibilityValue={
          hasDuration
            ? {
                min: 0,
                max: Math.round(durationMillis / 1000),
                now: Math.round(Math.max(0, positionMillis) / 1000),
              }
            : undefined
        }
        onLayout={handleLayout}
        style={styles.touchTarget}
      >
        <PlaybackSeekTrack
          testIDPrefix={testIDPrefix}
          fillStyle={[fillBounds, fillStyle]}
          thumbStyle={thumbStyle}
          nativeViewGeneration={nativeViewGeneration}
        />
      </View>
    </GestureDetector>
  );
}

const styles = StyleSheet.create({
  touchTarget: { height: 44, justifyContent: "center" },
});

export type { PlaybackSeekBarProps };
