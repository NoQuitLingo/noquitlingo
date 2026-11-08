import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  ReduceMotion,
  useAnimatedReaction,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { motionTokens } from "../../../styles/tokens";
import {
  useStatsWidgetVisibility,
  type StatsWidgetAppearance,
  type StatsWidgetViewport,
} from "../useStatsWidgetVisibility";
import {
  PodcastRanking,
  PODCAST_RANKING_ROW_MIN_HEIGHT,
  type PodcastChannelEntry,
} from "./PerformanceWidgets";

const nativeOnly = { cssInterop: false } as const;
const stagger = motionTokens.stagger.section * 2;

const RankedEntrance = memo(function RankedEntrance({
  rank,
  feedId,
  entrance,
  active,
  children,
}: {
  rank: number;
  feedId: number;
  entrance: StatsWidgetAppearance;
  active: boolean;
  children: ReactNode;
}) {
  const { visible, appearance } = entrance;
  const progress = useSharedValue(0);
  const startedAppearance = useSharedValue(-1);
  const hasEntered = useSharedValue(false);
  useAnimatedReaction(
    () => ({ active, visible: visible.value, appearance: appearance.value }),
    (input) => {
      if (!input.active) {
        cancelAnimation(progress);
        progress.value = 0;
        startedAppearance.value = -1;
        return;
      }
      // Scrolling only gates the first start. Finish offscreen and re-arm
      // only when the period or screen deactivates, like the Stats charts.
      if (!input.visible || startedAppearance.value >= 0) return;
      startedAppearance.value = input.appearance;
      cancelAnimation(progress);
      progress.value = 0;
      // Initial mounting is already staggered by the owner. Retained rows
      // replay the same sequence without being unmounted on later visits.
      const delay = hasEntered.value ? (rank - 1) * stagger : 0;
      hasEntered.value = true;
      progress.value = withDelay(
        delay,
        withTiming(1, {
          duration: motionTokens.duration.standard,
          easing: Easing.out(Easing.cubic),
          reduceMotion: ReduceMotion.System,
        }),
        ReduceMotion.System,
      );
    },
    [
      active,
      appearance,
      hasEntered,
      progress,
      rank,
      startedAppearance,
      visible,
    ],
  );
  useEffect(() => () => cancelAnimation(progress), [progress]);
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateY: (1 - progress.value) * motionTokens.distance.entrance },
    ],
  }));
  return (
    <Animated.View
      {...nativeOnly}
      testID={`podcast-ranking-entrance-${feedId}`}
      style={animatedStyle}
    >
      {children}
    </Animated.View>
  );
});

export function StatsPodcastRanking({
  channels,
  active,
  ...viewport
}: StatsWidgetViewport & {
  channels: PodcastChannelEntry[];
}) {
  const { ref, onLayout, visible, appearance } = useStatsWidgetVisibility({
    ...viewport,
    active,
  });
  const entrance = useMemo(
    () => ({ visible, appearance }),
    [visible, appearance],
  );
  const reducedMotion = useReducedMotion();
  const [inViewport, setInViewport] = useState(false);
  const [mountedRows, setMountedRows] = useState(0);
  useAnimatedReaction(
    () => visible.value,
    (next, previous) => {
      if (next !== previous) scheduleOnRN(setInViewport, next);
    },
    [visible],
  );
  useEffect(() => {
    if (!inViewport || mountedRows >= channels.length) return;
    // Schedule the next row only AFTER the previous row's React commit. A busy
    // JS thread cannot accumulate a batch of image/row mounts behind timers.
    const timer = setTimeout(
      () => setMountedRows((count) => count + 1),
      mountedRows === 0 || reducedMotion ? 0 : stagger,
    );
    return () => clearTimeout(timer);
  }, [channels.length, inViewport, mountedRows, reducedMotion]);
  const renderRow = useCallback(
    (row: ReactNode, rank: number, feedId: number) =>
      rank <= mountedRows ? (
        <RankedEntrance
          rank={rank}
          feedId={feedId}
          entrance={entrance}
          active={active}
        >
          {row}
        </RankedEntrance>
      ) : (
        <View
          {...nativeOnly}
          style={{ minHeight: PODCAST_RANKING_ROW_MIN_HEIGHT }}
        />
      ),
    [active, entrance, mountedRows],
  );
  return (
    <View
      {...nativeOnly}
      ref={ref}
      collapsable={false}
      onLayout={onLayout}
      testID="stats-podcast-ranking-reveal"
    >
      <PodcastRanking channels={channels} renderRow={renderRow} />
    </View>
  );
}
