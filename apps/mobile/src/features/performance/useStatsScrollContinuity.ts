import {
  createElement,
  useCallback,
  useLayoutEffect,
  useMemo,
  useState,
} from "react";
import { scheduleOnRN } from "react-native-worklets";
import {
  canAnchorViewport,
  ReadingAnchor,
} from "../../../modules/reading-end-anchor";
import {
  Platform,
  type LayoutChangeEvent,
  type ScrollView,
} from "react-native";
import {
  runOnUI,
  scrollTo,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useSharedValue,
  type ScrollEvent,
} from "react-native-reanimated";
import {
  PERFORMANCE_GRANULARITY_OPTIONS,
  type PerformanceGranularity,
} from "@noquitlingo/shared";

const ios = Platform.OS === "ios";
const PERIODS = PERFORMANCE_GRANULARITY_OPTIONS.map(({ value }) => value);
const SECTIONS = ["trends", "activity"] as const;
type Section = (typeof SECTIONS)[number];
type SectionOffsets = Record<Section, number | null>;
type Position = {
  period: PerformanceGranularity;
  y: number;
  section: Section | null;
  offset: number;
  endGap?: number;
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
      // Compare the same section when switching periods. The bottom of
      // a four-row report is not the bottom of a ten-row report.
      position.value = {
        ...current,
        period: activePeriod,
        y,
        endGap: undefined,
      };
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
  const moving = useSharedValue(false);
  const size = useSharedValue({ viewport: 0, content: 0 });
  // A viewport can grow past the user's position, then shrink again. Let
  // the existing native footer marker follow the last row before paint;
  // the UI worklet retains the same intent for mirrors and older builds.
  const [gap, setGap] = useState<number>();
  useLayoutEffect(() => {
    if (!active) setGap(undefined);
  }, [active]);
  const record = useCallback(
    (event: ScrollEvent) => {
      "worklet";
      if (!active || position.value.period !== period) return;
      const y = Math.max(0, event.contentOffset.y);
      const maxY = event.contentSize?.height - event.layoutMeasurement?.height;
      const current = position.value;
      if (ios && !moving.value) {
        // Neither a viewport clamp nor our own restoration is a gesture.
        if (
          Math.abs(y - current.y) < 1 ||
          (y >= maxY - 1 && y < current.y - 1) ||
          (current.endGap !== undefined && (y > 0 || maxY <= 0))
        )
          return;
      }
      const next = capturePosition(period, y, page.sections.value);
      if (ios && moving.value && maxY > 0 && y > 0 && maxY - y < 96) {
        next.endGap = Math.max(0, maxY - y);
      }
      position.value = next;
      sync();
    },
    [active, moving, page, period, position, sync],
  );
  const finish = useCallback(
    (event: ScrollEvent) => {
      "worklet";
      if (!moving.value) return;
      record(event);
      moving.value = false;
      if (ios && active && position.value.period === period) {
        scheduleOnRN(setGap, position.value.endGap);
      }
    },
    [active, moving, period, position, record],
  );
  const onScroll = useAnimatedScrollHandler(
    {
      onBeginDrag: () => {
        moving.value = true;
        if (ios) scheduleOnRN(setGap, undefined);
      },
      onEndDrag: finish,
      onMomentumBegin: () => {
        moving.value = true;
      },
      onMomentumEnd: finish,
      onScroll: record,
    },
    [finish, moving, record],
  );
  // A status-bar tap doesn't start a drag. Disarm the footer just as
  // a finger scroll would, or the next resize will jump back to the tail.
  const onScrollToTop = useCallback(() => {
    if (!active) return;
    setGap(undefined);
    runOnUI(() => {
      "worklet";
      if (position.value.period !== period) return;
      moving.value = false;
      position.value = capturePosition(period, 0, page.sections.value);
      sync();
    })();
  }, [active, moving, page, period, position, sync]);
  const realign = useCallback(() => {
    "worklet";
    const current = position.value;
    if (
      ios &&
      !moving.value &&
      current.period === period &&
      page.ref() &&
      (current.y > 0 || current.endGap !== undefined || current.section)
    ) {
      const { content, viewport } = size.value;
      const target =
        current.endGap !== undefined && content > 0 && viewport > 0
          ? Math.max(0, content - viewport - current.endGap)
          : targetOffset(current, page.sections.value);
      if (current.endGap !== undefined) {
        // A growing ranking or a taller panel changes the distance from
        // the calendar. Mirror the *displayed* section, not the old drag.
        position.value = {
          ...capturePosition(period, target, page.sections.value),
          endGap: current.endGap,
        };
      } else if (target !== current.y) {
        position.value = { ...current, y: target };
      }
      if (current.endGap === undefined || !canAnchorViewport) {
        scrollTo(page.ref, 0, target, false);
      }
    }
    sync();
  }, [moving, page, period, position, size, sync]);
  const updateSection = useCallback(
    (section: Section, event: LayoutChangeEvent) => {
      const top = event.nativeEvent.layout.y;
      runOnUI(() => {
        "worklet";
        page.sections.value = { ...page.sections.value, [section]: top };
        if (
          position.value.period === period &&
          (!ios ||
            (!position.value.section && position.value.endGap === undefined))
        ) {
          position.value = capturePosition(
            period,
            position.value.y,
            page.sections.value,
          );
        }
        realign();
      })();
    },
    [page, period, position, realign],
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
  const restore = useCallback(
    (layout: LayoutChangeEvent | number, height?: number) => {
      const viewport =
        typeof layout === "number"
          ? undefined
          : layout.nativeEvent.layout.height;
      runOnUI(() => {
        "worklet";
        const resized =
          viewport !== undefined && viewport !== size.value.viewport;
        size.value = {
          viewport: viewport ?? size.value.viewport,
          content: height ?? size.value.content,
        };
        realign();
        if (resized && ios && position.value.period === period) {
          // Closing a player can expose another widget without changing
          // scrollY or any widget's own bounds. Recheck the visible area.
          position.value = { ...position.value };
        }
      })();
    },
    [period, position, realign, size],
  );
  return useMemo(
    () => ({
      ref: page.ref,
      endAnchor:
        active && ReadingAnchor && gap !== undefined
          ? createElement(ReadingAnchor, {
              pointerEvents: "none",
              accessible: false,
              style: { position: "absolute", width: 1, height: 1 },
              ...(canAnchorViewport ? { followViewport: true } : {}),
              endGap: gap,
            })
          : null,
      onScroll,
      onScrollToTop,
      onTrendsLayout,
      onActivityLayout,
      restore,
    }),
    [
      active,
      gap,
      page.ref,
      onScroll,
      onScrollToTop,
      onTrendsLayout,
      onActivityLayout,
      restore,
    ],
  );
}
