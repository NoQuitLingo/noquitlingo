import { useMemo } from "react";
import type { View } from "react-native";
import type { PanGesture } from "react-native-gesture-handler";
import {
  measure,
  useAnimatedRef,
  type AnimatedRef,
} from "react-native-reanimated";

export interface StatsChartRefs {
  trends: AnimatedRef<View>;
  activity: AnimatedRef<View>;
}

function useChartRefs(): StatsChartRefs {
  const trends = useAnimatedRef<View>();
  const activity = useAnimatedRef<View>();
  return useMemo(() => ({ trends, activity }), [trends, activity]);
}

export function useStatsChartGestureExclusions() {
  const day = useChartRefs();
  const week = useChartRefs();
  const month = useChartRefs();
  const regions = useMemo(() => ({ day, week, month }), [day, week, month]);
  const onTouchesDown = useMemo<
    Parameters<PanGesture["onTouchesDown"]>[0]
  >(() => {
    const refs = [
      day.trends,
      day.activity,
      week.trends,
      week.activity,
      month.trends,
      month.activity,
    ];
    return (event, manager) => {
      "worklet";
      const touch = event.allTouches[0];
      if (!touch || event.numberOfTouches !== 1) {
        manager.fail();
        return;
      }
      for (const ref of refs) {
        // Animated refs expose the native host on the UI thread. Loading or
        // not-yet-mounted pages have no host and must not be measured.
        if (!ref()) continue;
        const bounds = measure(ref);
        if (
          bounds &&
          touch.absoluteX >= bounds.pageX &&
          touch.absoluteX <= bounds.pageX + bounds.width &&
          touch.absoluteY >= bounds.pageY &&
          touch.absoluteY <= bounds.pageY + bounds.height
        ) {
          // Exclude the whole card, including headings, padding, and scroll
          // edges. Current page bounds stay correct through scrolling and
          // interrupted pager motion, without JS layout/scroll event races.
          manager.fail();
          return;
        }
      }
    };
  }, [day, week, month]);
  return { regions, onTouchesDown };
}
