import { useCallback, useLayoutEffect, useMemo } from "react";
import type { LayoutChangeEvent, ScrollView } from "react-native";
import {
  runOnUI,
  scrollTo,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue,
} from "react-native-reanimated";
import {
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@lumoralingo/shared";

const PERIODS = PERFORMANCE_GRANULARITY_OPTIONS.map(({ value }) => value);
const SECTIONS = ["trends", "activity"] as const;
type Section = (typeof SECTIONS)[number];
type SectionOffsets = Record<Section, number | null>;
type Position = {
  period: PerformanceGranularity;
  y: number;
  section: Section | null;
  offset: number;
};

function useScrollPage() {
  const ref = useAnimatedRef<ScrollView>();
  const sections = useSharedValue<SectionOffsets>({
    trends: null,
    activity: null,
  });
  return useMemo(() => ({ ref, sections }), [ref, sections]);
}

function capturePosition(
  period: PerformanceGranularity,
  y: number,
  sections: SectionOffsets,
): Position {
  "worklet";
  const position: Position = { period, y, section: null, offset: y };
  for (const section of SECTIONS) {
    const top = sections[section];
    if (top !== null && Math.abs(y - top) < Math.abs(position.offset)) {
      position.section = section;
      position.offset = y - top;
    }
  }
  return position;
}

function targetOffset(position: Position, sections: SectionOffsets): number {
  "worklet";
  const top = position.section ? sections[position.section] : null;
  return Math.max(0, top === null ? position.y : top + position.offset);
}

/** Align retained panes before they are revealed, not after the swipe settles. */
export function useStatsScrollContinuity(activePeriod: PerformanceGranularity) {
  const day = useScrollPage();
  const week = useScrollPage();
  const month = useScrollPage();
  const pages = useMemo(() => ({ day, week, month }), [day, week, month]);
  const position = useSharedValue<Position>({
    period: activePeriod,
    y: 0,
    section: null,
    offset: 0,
  });
  const sync = useCallback(() => {
    "worklet";
    const current = position.value;
    for (const period of PERIODS) {
      const page = pages[period];
      if (period !== current.period && page.ref()) {
        scrollTo(
          page.ref,
          0,
          targetOffset(current, page.sections.value),
          false,
        );
      }
    }
  }, [pages, position]);

  useLayoutEffect(() => {
    runOnUI(() => {
      "worklet";
      const current = position.value;
      if (current.period === activePeriod) return;
      const page = pages[activePeriod];
      const y = targetOffset(current, page.sections.value);
      position.value = { ...current, period: activePeriod, y };
      if (page.ref()) scrollTo(page.ref, 0, y, false);
      sync();
    })();
  }, [activePeriod, pages, position, sync]);

  return useMemo(() => ({ pages, position, sync }), [pages, position, sync]);
}

export type StatsScrollContinuity = ReturnType<typeof useStatsScrollContinuity>;

export function useStatsPeriodScroll(
  period: PerformanceGranularity,
  active: boolean,
  { pages, position, sync }: StatsScrollContinuity,
) {
  const page = pages[period];
  const onScroll = useAnimatedScrollHandler(
    {
      onScroll: (event) => {
        // Mirrored/clamped events from hidden panes cannot overwrite the user's
        // position or feed programmatic scrolling back into the active pane.
        if (!active) return;
        position.value = capturePosition(
          period,
          Math.max(0, event.contentOffset.y),
          page.sections.value,
        );
        sync();
      },
    },
    [active, page, period, position, sync],
  );
  const updateSection = useCallback(
    (section: Section, event: LayoutChangeEvent) => {
      const top = event.nativeEvent.layout.y;
      runOnUI(() => {
        "worklet";
        page.sections.value = { ...page.sections.value, [section]: top };
        if (position.value.period === period) {
          position.value = capturePosition(
            period,
            position.value.y,
            page.sections.value,
          );
        }
        sync();
      })();
    },
    [page, period, position, sync],
  );
  const onTrendsLayout = useCallback(
    (event: LayoutChangeEvent) => updateSection("trends", event),
    [updateSection],
  );
  const onActivityLayout = useCallback(
    (event: LayoutChangeEvent) => updateSection("activity", event),
    [updateSection],
  );
  // An early scrollTo can be clamped while a neighboring report is loading.
  // Retry when its real content/viewport geometry arrives, without animating.
  const restore = useCallback(() => runOnUI(sync)(), [sync]);
  return useMemo(
    () => ({
      ref: page.ref,
      onScroll,
      onTrendsLayout,
      onActivityLayout,
      restore,
    }),
    [page.ref, onScroll, onTrendsLayout, onActivityLayout, restore],
  );
}
