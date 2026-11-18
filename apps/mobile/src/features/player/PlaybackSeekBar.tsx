import { playMobileHaptic } from "../../lib/mobileHaptics";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AppState,
  StyleSheet,
  View,
  type LayoutChangeEvent,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Reanimated, {
  cancelAnimation,
  type SharedValue,
  useAnimatedReaction,
  useAnimatedStyle,
  useSharedValue,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { useThemedStyles } from "../../theme/mobileThemeContext";
import { createThemedStyles } from "../../theme/mobileTheme";
import { rgbaToken } from "../../styles/tokens";

const POSITION_SYNC_DURATION_MS = 220;
const SEEK_THUMB_SIZE = 12;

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
  thumbTone?: "primary" | "foreground";
  trackTone?: "primary" | "subtle";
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
  thumbTone = "primary",
  trackTone = "primary",
}: PlaybackSeekBarProps) {
  const themedStyles = useThemedStyles(styles);
  const trackWidth = useSharedValue(0);
  const progress = useSharedValue(
    durationMillis > 0 ? clampUnit(positionMillis / durationMillis) : 0,
  );
  const isDragging = useSharedValue(false);
  const isSeekPending = useSharedValue(false);
  const hasCommittedSeekPreview = useSharedValue(false);
  const syncedPositionMillis = useSharedValue(positionMillis);
  const canSeek = !disabled && durationMillis > 1;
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
        progress:
          durationMillis > 0 ? clampUnit(nextPosition / durationMillis) : 0,
        syncBlocked:
          isDragging.value || isSeekPending.value || shouldHoldExternalSync,
      };
    },
    (next, previous) => {
      if (
        next.syncBlocked ||
        (next.progress === previous?.progress &&
          next.syncBlocked === previous.syncBlocked)
      ) {
        return;
      }
      hasCommittedSeekPreview.value = false;
      progress.value = withTiming(next.progress, {
        duration: POSITION_SYNC_DURATION_MS,
      });
    },
  );

  const seekGesture = useMemo(
    () =>
      Gesture.Pan()
        .enabled(canSeek)
        .minDistance(0)
        .shouldCancelWhenOutside(false)
        .onStart((event) => {
          if (
            !canSeek ||
            isSeekPending.value ||
            trackWidth.value <= 0 ||
            durationMillis <= 1
          ) {
            return;
          }
          cancelAnimation(progress);
          hasCommittedSeekPreview.value = false;
          isDragging.value = true;
          progress.value = clampUnit(event.x / trackWidth.value);
        })
        .onUpdate((event) => {
          if (!isDragging.value || trackWidth.value <= 0) return;
          progress.value = clampUnit(event.x / trackWidth.value);
        })
        .onEnd((event) => {
          if (!isDragging.value || trackWidth.value <= 0) return;
          const nextProgress = clampUnit(event.x / trackWidth.value);
          progress.value = nextProgress;
          hasCommittedSeekPreview.value = true;
          isSeekPending.value = true;
          scheduleOnRN(
            commitSeek,
            Math.round(nextProgress * Math.max(0, durationMillis)),
          );
        })
        .onFinalize((_event, success) => {
          isDragging.value = false;
          if (success) return;
          hasCommittedSeekPreview.value = false;
          const nextPosition =
            livePositionMillis?.value ?? syncedPositionMillis.value;
          progress.value = withTiming(
            durationMillis > 0 ? clampUnit(nextPosition / durationMillis) : 0,
            { duration: POSITION_SYNC_DURATION_MS },
          );
        }),
    [
      canSeek,
      commitSeek,
      durationMillis,
      hasCommittedSeekPreview,
      isDragging,
      isSeekPending,
      livePositionMillis,
      progress,
      syncedPositionMillis,
      trackWidth,
    ],
  );

  const fillStyle = useAnimatedStyle(() => {
    const width = Math.max(trackWidth.value, 0);
    return {
      // The fill itself is full width and moves behind the clipped track.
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
      // Keep the leading handle visible while native layout/playback timing
      // settles instead of hiding it together with the unmeasured fill.
      opacity: 1,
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
        accessibilityLabel={accessibilityLabel}
        accessibilityRole="adjustable"
        accessibilityState={{ disabled: !canSeek }}
        accessibilityValue={{
          min: 0,
          max: Math.round(Math.max(0, durationMillis) / 1000),
          now: Math.round(Math.max(0, positionMillis) / 1000),
        }}
        onLayout={handleLayout}
        style={themedStyles.touchTarget}
      >
        <View style={themedStyles.trackContainer}>
          <View
            testID={`${testIDPrefix}-track`}
            style={[
              themedStyles.track,
              trackTone === "subtle" ? themedStyles.subtleTrack : undefined,
            ]}
          >
            <Reanimated.View
              key={`fill-${nativeViewGeneration}`}
              testID={`${testIDPrefix}-fill`}
              style={[themedStyles.fill, fillStyle]}
            />
          </View>
          <Reanimated.View
            key={`thumb-${nativeViewGeneration}`}
            testID={`${testIDPrefix}-thumb`}
            style={[
              themedStyles.thumb,
              thumbTone === "foreground"
                ? themedStyles.foregroundThumb
                : undefined,
              thumbStyle,
            ]}
          />
        </View>
      </View>
    </GestureDetector>
  );
}

const styles = createThemedStyles(({ colors }) => ({
  touchTarget: {
    height: 44,
    justifyContent: "center",
  },
  trackContainer: {
    position: "relative",
    height: SEEK_THUMB_SIZE,
    justifyContent: "center",
  },
  track: {
    height: 6,
    overflow: "hidden",
    borderRadius: 999,
    backgroundColor: rgbaToken(colors.action.primaryBgRgb, 0.2),
  },
  subtleTrack: {
    backgroundColor: colors.surface.subtle,
  },
  fill: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    borderRadius: 999,
    backgroundColor: colors.action.primaryBg,
  },
  thumb: {
    position: "absolute",
    top: 0,
    left: 0,
    width: SEEK_THUMB_SIZE,
    height: SEEK_THUMB_SIZE,
    borderRadius: SEEK_THUMB_SIZE / 2,
    backgroundColor: colors.action.primaryBg,
  },
  foregroundThumb: {
    backgroundColor: colors.text.primary,
  },
}));

export type { PlaybackSeekBarProps };
