import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useSyncExternalStore,
  type ComponentProps,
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
// The ranking can enter partway down a retained report. Keep row order
// but don't make the first visible row wait for a screenful above it.
const stagger = motionTokens.stagger.section;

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

// Keep admission outside the container's React state. Each row selects a boolean
// snapshot, so admitting one row only renders that row, not the ranking content.
function createRowAdmission() {
  const listeners = new Set<() => void>();
  let requested = 0;
  let committed = 0;
  let rowCount = 0;
  let delay = stagger;
  let visible = false;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const schedule = () => {
    if (
      !running ||
      !visible ||
      timer !== undefined ||
      requested > committed ||
      committed >= rowCount
    ) {
      return;
    }
    timer = setTimeout(
      () => {
        timer = undefined;
        if (!running || !visible) return;
        requested = committed + 1;
        for (const notify of listeners) notify();
      },
      committed === 0 ? 0 : delay,
    );
  };

  return {
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    isAdmitted: (rank: number) => rank <= requested,
    configure(count: number, reducedMotion: boolean) {
      rowCount = count;
      delay = reducedMotion ? 0 : stagger;
      running = true;
      schedule();
    },
    setVisible(next: boolean) {
      visible = next;
      if (next) schedule();
      else clearTimer();
    },
    didCommit(rank: number) {
      // A request is not a commit: wait for the admitted row's effect before
      // scheduling another. Busy JS cannot accumulate queued row mounts.
      if (rank !== requested || committed >= requested) return;
      committed = rank;
      schedule();
    },
    stop() {
      running = false;
      clearTimer();
    },
  };
}

type RowAdmission = ReturnType<typeof createRowAdmission>;

const DeferredRankedRow = memo(function DeferredRankedRow({
  admission,
  rank,
  ...props
}: ComponentProps<typeof RankedEntrance> & { admission: RowAdmission }) {
  const getSnapshot = useCallback(
    () => admission.isAdmitted(rank),
    [admission, rank],
  );
  const mounted = useSyncExternalStore(admission.subscribe, getSnapshot);
  useEffect(() => {
    if (mounted) admission.didCommit(rank);
  }, [admission, mounted, rank]);
  return mounted ? (
    <RankedEntrance rank={rank} {...props} />
  ) : (
    <View
      {...nativeOnly}
      style={{ minHeight: PODCAST_RANKING_ROW_MIN_HEIGHT }}
    />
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
  const admission = useMemo(createRowAdmission, []);
  const setInViewport = admission.setVisible;
  useAnimatedReaction(
    () => visible.value,
    (next, previous) => {
      if (next !== previous) scheduleOnRN(setInViewport, next);
    },
    [setInViewport, visible],
  );
  useEffect(() => {
    admission.configure(channels.length, reducedMotion);
    return admission.stop;
  }, [admission, channels.length, reducedMotion]);
  const renderRow = useCallback(
    (row: ReactNode, rank: number, feedId: number) => (
      <DeferredRankedRow
        admission={admission}
        rank={rank}
        feedId={feedId}
        entrance={entrance}
        active={active}
      >
        {row}
      </DeferredRankedRow>
    ),
    [active, admission, entrance],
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
