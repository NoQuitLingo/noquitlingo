import React from "react";
import {
  AppState,
  StyleSheet,
  Text,
  type AppStateStatus,
  type ScrollView,
} from "react-native";
import {
  act,
  cleanupAsync,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { ReduceMotion, type AnimatedRef } from "react-native-reanimated";
import { Stop } from "react-native-svg";
import type { StatsScrollContinuity } from "../useStatsScrollContinuity";
import * as widgetVisibility from "../useStatsWidgetVisibility";
import type { StatsWidgetAppearance } from "../useStatsWidgetVisibility";
import { useStatsWidgetVisibility as useAndroidWidgetVisibility } from "../useStatsWidgetVisibility.android";

type Reaction = {
  prepare: () => unknown;
  react: (input: unknown, previous: unknown) => void;
  previous: unknown;
};
const mockReactions: Reaction[] = [];
const mockMeasure = jest.fn();
const mockPodcastRankingRender = jest.fn();
const mockCancelAnimation = jest.fn();
const mockWithDelay = jest.fn(
  (_delay: number, animation: number, _reduceMotion?: unknown) => animation,
);
const mockWithTiming = jest.fn(
  (
    target: number,
    _options: unknown,
    complete?: (finished: boolean) => void,
  ) => {
    complete?.(true);
    return target;
  },
);
const mockViewportRef = (() => true) as unknown as AnimatedRef<ScrollView>;
let mockChartBounds: {
  pageX: number;
  pageY: number;
  width: number;
  height: number;
};
let mockScrollPosition: StatsScrollContinuity["position"];

jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useReducedMotion: () => false,
  useAnimatedRef: () => {
    const holder = require("react").useRef(null);
    if (!holder.current) {
      const ref = (host?: unknown) => {
        if (host !== undefined) {
          ref.current = host;
          return;
        }
        return ref.current;
      };
      ref.current = null as unknown;
      holder.current = ref;
    }
    return holder.current;
  },
  useSharedValue: (value: unknown) =>
    require("react").useRef({ value }).current,
  useAnimatedReaction: (
    prepare: () => unknown,
    react: (input: unknown, previous: unknown) => void,
  ) => {
    const React = require("react");
    const record = React.useRef({ prepare, react, previous: null });
    record.current.prepare = prepare;
    record.current.react = react;
    React.useEffect(() => {
      const current = record.current;
      mockReactions.push(current);
      return () => mockReactions.splice(mockReactions.indexOf(current), 1);
    }, []);
  },
  useDerivedValue: (factory: () => unknown) => ({
    get value() {
      return factory();
    },
  }),
  useAnimatedStyle: (factory: () => unknown) => ({
    __animatedStyleFactory: factory,
  }),
  cancelAnimation: (...args: unknown[]) => mockCancelAnimation(...args),
  withTiming: (...args: Parameters<typeof mockWithTiming>) =>
    mockWithTiming(...args),
  withDelay: (...args: Parameters<typeof mockWithDelay>) =>
    mockWithDelay(...args),
  measure: (ref: unknown) => mockMeasure(ref),
}));

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 24, left: 0 }),
}));
jest.mock("react-native-svg", () => ({
  Circle: "Circle",
  Path: "Path",
  Svg: "Svg",
  Defs: "Defs",
  LinearGradient: "LinearGradient",
  Rect: "Rect",
  Stop: "Stop",
}));
jest.mock("../../podcast/PodcastArtworkImage", () => ({
  PodcastArtworkImage: () => null,
}));
function mockRenderPodcastRanking(props: Record<string, unknown>) {
  mockPodcastRankingRender();
  const Ranking = jest.requireActual("./PerformanceWidgets").PodcastRanking;
  return <Ranking {...props} />;
}
jest.mock("./PerformanceWidgets", () => ({
  ...jest.requireActual("./PerformanceWidgets"),
  PodcastRanking: require("react").memo(mockRenderPodcastRanking),
}));

import { StatsChartReveal, StatsChartRevealPlot } from "./StatsChartReveal";
import { DailyTrendChart, LearningActivityHeatmap } from "./PerformanceWidgets";
import { StatsPodcastRanking } from "./StatsPodcastRanking";
import { StatsMetricValue } from "./StatsMetricValue";

function Chart({
  ready = true,
  active = true,
  plotReady = true,
  staticLeftInset = 0,
  result = "Chart result",
}: {
  ready?: boolean;
  active?: boolean;
  plotReady?: boolean;
  staticLeftInset?: number;
  result?: string;
}) {
  return (
    <StatsChartReveal
      ready={ready}
      active={active}
      viewportRef={mockViewportRef}
      scrollPosition={mockScrollPosition}
      testID="chart-entrance"
    >
      <Text>Chart label</Text>
      <StatsChartRevealPlot
        testID="chart-reveal"
        ready={plotReady}
        staticLeftInset={staticLeftInset}
      >
        <Text>{result}</Text>
      </StatsChartRevealPlot>
    </StatsChartReveal>
  );
}
function layout() {
  for (const id of ["chart-entrance", "chart-reveal"]) {
    fireEvent(screen.getByTestId(id), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 200 } },
    });
  }
}
function reactToVisibility() {
  act(() => {
    // Child effects can register before the widget visibility owner. A second
    // pass flushes the dependent animation worklets in the same simulated frame.
    for (let pass = 0; pass < 2; pass += 1) {
      for (const reaction of mockReactions) {
        const input = reaction.prepare();
        reaction.react(input, reaction.previous);
        reaction.previous = input;
      }
    }
  });
}
function animatedStyle(id: string) {
  const style = StyleSheet.flatten(
    screen.getByTestId(id, { includeHiddenElements: true }).props.style,
  );
  return style.__animatedStyleFactory?.() ?? style;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockReactions.length = 0;
  mockWithTiming
    .mockReset()
    .mockImplementation((target, _options, complete) => {
      complete?.(true);
      return target;
    });
  mockChartBounds = { pageX: 16, pageY: 120, width: 300, height: 200 };
  mockScrollPosition = {
    value: { period: "day", y: 0, section: null, offset: 0 },
  } as StatsScrollContinuity["position"];
  mockMeasure.mockImplementation((ref) =>
    ref === mockViewportRef
      ? { pageX: 0, pageY: 0, width: 360, height: 700 }
      : mockChartBounds,
  );
});
afterEach(async () => {
  await cleanupAsync();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it("mounts podcast channels in rank order without replaying on scroll, and replays on period return", () => {
  jest.useFakeTimers();
  const listener = jest.spyOn(AppState, "addEventListener");
  const channels = [
    {
      feed_id: 30,
      title: "Third channel",
      total_seconds: 60,
      total_minutes: 1,
    },
    {
      feed_id: 10,
      title: "First channel",
      total_seconds: 600,
      total_minutes: 10,
    },
    {
      feed_id: 40,
      title: "Last channel",
      total_seconds: 30,
      total_minutes: 0.5,
    },
    {
      feed_id: 20,
      title: "Second channel",
      total_seconds: 300,
      total_minutes: 5,
    },
  ];
  const ranking = (active = true) => (
    <StatsPodcastRanking
      channels={channels}
      ready
      active={active}
      viewportRef={mockViewportRef}
      scrollPosition={mockScrollPosition}
    />
  );
  const view = render(ranking(false));
  fireEvent(screen.getByTestId("stats-podcast-ranking-reveal"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 500 } },
  });
  reactToVisibility();
  act(() => jest.advanceTimersByTime(5000));
  expect(screen.queryByText("First channel")).toBeNull();
  expect(mockWithDelay).not.toHaveBeenCalled();
  view.rerender(ranking());
  reactToVisibility();
  const rankingRenders = mockPodcastRankingRender.mock.calls.length;
  const mountedAt: number[] = [];
  for (const [index, id] of [10, 20, 30, 40].entries()) {
    act(() => {
      if (index === 0) jest.advanceTimersByTime(5000);
      else jest.advanceTimersToNextTimer();
    });
    reactToVisibility();
    mountedAt.push(Date.now());
    // Even a delayed JS tick may admit only one row, never a queued burst.
    expect(screen.queryAllByTestId(/^podcast-ranking-row-/)).toHaveLength(
      index + 1,
    );
    expect(screen.getByTestId(`podcast-ranking-badge-${id}`)).toHaveTextContent(
      String(index + 1),
    );
  }
  expect(mockWithDelay.mock.calls.map(([delay]) => delay)).toEqual([
    0, 0, 0, 0,
  ]);
  mountedAt
    .slice(1)
    .forEach((time, index) => expect(time).toBeGreaterThan(mountedAt[index]));
  expect(
    mockWithDelay.mock.calls.every(
      ([, , mode]) => mode === ReduceMotion.System,
    ),
  ).toBe(true);
  for (const [index, id] of [10, 20, 30, 40].entries()) {
    expect(screen.getByTestId(`podcast-ranking-badge-${id}`)).toHaveTextContent(
      String(index + 1),
    );
  }
  expect(screen.getByText("Last channel")).toBeTruthy();
  expect(mockPodcastRankingRender).toHaveBeenCalledTimes(rankingRenders);
  view.rerender(ranking());
  reactToVisibility();
  expect(mockWithDelay).toHaveBeenCalledTimes(4);
  mockChartBounds.pageY = 800;
  reactToVisibility();
  mockChartBounds.pageY = 120;
  reactToVisibility();
  expect(mockWithDelay).toHaveBeenCalledTimes(4);
  const onChange = listener.mock.calls.find(
    ([event]) => event === "change",
  )![1] as (state: AppStateStatus) => void;
  act(() => onChange("active"));
  reactToVisibility();
  expect(mockWithDelay).toHaveBeenCalledTimes(4);

  view.rerender(ranking(false));
  reactToVisibility();
  view.rerender(ranking());
  reactToVisibility();
  expect(mockWithDelay).toHaveBeenCalledTimes(8);
  const replayDelays = mockWithDelay.mock.calls
    .slice(4)
    .map(([delay]) => delay);
  expect(replayDelays[0]).toBe(0);
  replayDelays
    .slice(1)
    .forEach((delay, index) =>
      expect(delay).toBeGreaterThan(replayDelays[index]),
    );
});

it("pauses pending podcast rows offscreen, resumes with current data, and cancels admission on unmount", () => {
  jest.useFakeTimers();
  const channels = [
    {
      feed_id: 10,
      title: "First channel",
      total_seconds: 600,
      total_minutes: 10,
    },
    {
      feed_id: 20,
      title: "Second channel",
      total_seconds: 300,
      total_minutes: 5,
    },
    {
      feed_id: 30,
      title: "Third channel",
      total_seconds: 60,
      total_minutes: 1,
    },
  ];
  const ranking = (entries = channels) => (
    <StatsPodcastRanking
      channels={entries}
      ready
      active
      viewportRef={mockViewportRef}
      scrollPosition={mockScrollPosition}
    />
  );
  const view = render(ranking());
  fireEvent(screen.getByTestId("stats-podcast-ranking-reveal"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 500 } },
  });
  reactToVisibility();
  act(() => jest.advanceTimersByTime(0));
  reactToVisibility();
  expect(screen.getByText("First channel")).toBeTruthy();
  expect(screen.queryByText("Second channel")).toBeNull();

  mockChartBounds.pageY = 800;
  reactToVisibility();
  act(() => jest.advanceTimersByTime(5000));
  expect(screen.queryAllByTestId(/^podcast-ranking-row-/)).toHaveLength(1);
  view.rerender(
    ranking([
      channels[0],
      { ...channels[1], title: "Updated second channel" },
      channels[2],
    ]),
  );
  mockChartBounds.pageY = 120;
  reactToVisibility();
  act(() => jest.advanceTimersToNextTimer());
  reactToVisibility();
  expect(screen.getByText("Updated second channel")).toBeTruthy();
  expect(screen.queryByText("Second channel")).toBeNull();
  expect(screen.queryByText("Third channel")).toBeNull();

  view.unmount();
  expect(jest.getTimerCount()).toBe(0);
});

it("keeps an in-flight podcast entrance intact offscreen without restarting on return", () => {
  jest.useFakeTimers();
  mockWithTiming.mockReturnValue(0.5);
  render(
    <StatsPodcastRanking
      channels={[
        {
          feed_id: 10,
          title: "First channel",
          total_seconds: 600,
          total_minutes: 10,
        },
      ]}
      ready
      active
      viewportRef={mockViewportRef}
      scrollPosition={mockScrollPosition}
    />,
  );
  fireEvent(screen.getByTestId("stats-podcast-ranking-reveal"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 200 } },
  });
  reactToVisibility();
  act(() => jest.advanceTimersByTime(0));
  reactToVisibility();
  const row = screen.getByText("First channel");
  expect(animatedStyle("podcast-ranking-entrance-10").opacity).toBe(0.5);

  mockChartBounds.pageY = 800;
  reactToVisibility();
  expect(animatedStyle("podcast-ranking-entrance-10").opacity).toBe(0.5);
  mockChartBounds.pageY = 120;
  reactToVisibility();
  expect(screen.getByText("First channel")).toBe(row);
  expect(mockWithDelay).toHaveBeenCalledTimes(1);
});

it("counts loaded metrics to their actual values without accepting stale animation frames", () => {
  const entrance = {
    visible: { value: true },
    appearance: { value: 1 },
  } as StatsWidgetAppearance;
  const view = render(
    <StatsMetricValue active kind="words" value={null} entrance={entrance} />,
  );
  reactToVisibility();
  expect(screen.getByText("—")).toBeTruthy();
  expect(mockWithTiming).not.toHaveBeenCalled();
  let finishOld!: (finished: boolean) => void;
  mockWithTiming.mockImplementationOnce((_target, _options, complete) => {
    finishOld = complete!;
    return 600;
  });
  view.rerender(
    <StatsMetricValue active kind="words" value={1200} entrance={entrance} />,
  );
  reactToVisibility();
  expect(screen.getByText("600")).toBeTruthy();
  let finishCurrent!: (finished: boolean) => void;
  mockWithTiming.mockImplementationOnce((_target, _options, complete) => {
    finishCurrent = complete!;
    return 1800;
  });
  view.rerender(
    <StatsMetricValue active kind="words" value={2400} entrance={entrance} />,
  );
  reactToVisibility();
  expect(screen.getByText("1.8K")).toBeTruthy();
  act(() => finishOld(true));
  expect(screen.getByText("1.8K")).toBeTruthy();
  act(() => finishCurrent(true));
  expect(screen.getByText("2.4K")).toBeTruthy();
  expect(mockWithTiming).toHaveBeenLastCalledWith(
    2400,
    expect.objectContaining({ reduceMotion: ReduceMotion.System }),
    expect.any(Function),
  );
});

it("enters metrics once per active period, not on scroll or foreground visibility changes", () => {
  const entrance = {
    visible: { value: false },
    appearance: { value: 0 },
  } as StatsWidgetAppearance;
  const metric = (active: boolean, value = 1200) => (
    <StatsMetricValue
      active={active}
      kind="words"
      value={value}
      entrance={entrance}
    />
  );
  const view = render(metric(false));
  reactToVisibility();
  view.rerender(metric(true));
  reactToVisibility();
  expect(mockWithTiming).not.toHaveBeenCalled();

  let finish!: (finished: boolean) => void;
  mockWithTiming.mockImplementationOnce((_target, _options, complete) => {
    finish = complete!;
    return 600;
  });
  entrance.visible.value = true;
  entrance.appearance.value += 1;
  reactToVisibility();
  expect(screen.getByText("600")).toBeTruthy();
  expect(mockWithTiming).toHaveBeenCalledTimes(1);

  // Leave during the entrance: it may finish while hidden, but cannot re-arm.
  entrance.visible.value = false;
  reactToVisibility();
  act(() => finish(true));
  expect(screen.getByText("1.2K")).toBeTruthy();
  entrance.visible.value = true;
  entrance.appearance.value += 1;
  reactToVisibility();
  expect(screen.getByText("1.2K")).toBeTruthy();
  expect(mockWithTiming).toHaveBeenCalledTimes(1);

  // Hidden publications still replace old values without a fresh entrance.
  entrance.visible.value = false;
  view.rerender(metric(true, 2400));
  reactToVisibility();
  entrance.visible.value = true;
  entrance.appearance.value += 1;
  reactToVisibility();
  expect(screen.getByText("2.4K")).toBeTruthy();
  expect(mockWithTiming).toHaveBeenCalledTimes(1);

  view.rerender(metric(false, 2400));
  reactToVisibility();
  view.rerender(metric(true, 2400));
  reactToVisibility();
  expect(mockWithTiming).toHaveBeenCalledTimes(2);
});

it("keeps percentage units and the real accessible value while numbers are switching", () => {
  const entrance = {
    visible: { value: true },
    appearance: { value: 1 },
  } as StatsWidgetAppearance;
  let finish!: (finished: boolean) => void;
  mockWithTiming.mockImplementationOnce((_target, _options, complete) => {
    finish = complete!;
    return 0.42;
  });
  render(
    <StatsMetricValue active kind="rate" value={0.8} entrance={entrance} />,
  );
  reactToVisibility();
  expect(screen.getByLabelText("80%")).toHaveTextContent("42%");
  act(() => finish(true));
  expect(screen.getByText("80%")).toBeTruthy();
});

it("waits for loaded, laid-out results to enter the viewport and respects system reduced motion", () => {
  const view = render(<Chart ready={false} />);
  reactToVisibility();
  expect(animatedStyle("chart-reveal-mask").transform).toEqual([
    { translateX: -64 },
  ]);
  layout();
  reactToVisibility();
  expect(mockWithTiming).not.toHaveBeenCalled();
  mockChartBounds.pageY = 900;
  view.rerender(<Chart />);
  reactToVisibility();
  expect(mockWithTiming).not.toHaveBeenCalled();
  mockChartBounds.pageY = 120;
  reactToVisibility();
  expect(mockWithTiming).toHaveBeenCalledWith(
    1,
    expect.objectContaining({
      duration: expect.any(Number),
      reduceMotion: ReduceMotion.System,
    }),
    expect.any(Function),
  );
});

it("does not consume the reveal while the chart is behind the floating bottom tabs", () => {
  // Only Android's glass tabs overlay the measured scroll viewport.
  jest
    .spyOn(widgetVisibility, "useStatsWidgetVisibility")
    .mockImplementation(useAndroidWidgetVisibility);
  mockChartBounds.pageY = 680;
  render(<Chart />);
  layout();
  reactToVisibility();
  expect(mockWithTiming).not.toHaveBeenCalled();
  mockChartBounds.pageY = 560;
  reactToVisibility();
  expect(mockWithTiming).toHaveBeenCalledTimes(1);
});

it("waits for the whole plot to commit before revealing, without replaying for later virtualized columns", () => {
  const view = render(<Chart plotReady={false} />);
  layout();
  reactToVisibility();
  expect(mockWithTiming).not.toHaveBeenCalled();
  expect(screen.getByText("Chart label")).toBeVisible();
  view.rerender(<Chart />);
  reactToVisibility();
  expect(mockWithTiming).toHaveBeenCalledTimes(1);
  view.rerender(<Chart plotReady={false} />);
  reactToVisibility();
  view.rerender(<Chart />);
  reactToVisibility();
  expect(mockWithTiming).toHaveBeenCalledTimes(1);
});

it("keeps the native mask untouched when plot content updates before completion", () => {
  mockWithTiming.mockImplementation((target) => target);
  const view = render(<Chart />);
  layout();
  reactToVisibility();
  const nativeStyle = screen.getByTestId("chart-reveal-mask", {
    includeHiddenElements: true,
  }).props.style;
  view.rerender(<Chart result="Updated result" />);
  reactToVisibility();
  expect(screen.getByText("Updated result")).toBeTruthy();
  // This is a native animation adapter contract: resubmitting the initial
  // animated style during a data/layout commit can cover the moving graph.
  expect(
    screen.getByTestId("chart-reveal-mask", {
      includeHiddenElements: true,
    }).props.style,
  ).toBe(nativeStyle);
  expect(mockWithTiming).toHaveBeenCalledTimes(1);
});

it("removes the finished mask so later Fabric commits cannot hide the graph again", () => {
  const view = render(<Chart />);
  expect(screen.getByText("Chart label")).toBeVisible();
  expect(
    screen.getByTestId("chart-reveal-mask", { includeHiddenElements: true }),
  ).toBeTruthy();
  layout();
  reactToVisibility();
  expect(
    screen.queryByTestId("chart-reveal-mask", { includeHiddenElements: true }),
  ).toBeNull();
  view.rerender(<Chart />);
  reactToVisibility();
  expect(
    screen.queryByTestId("chart-reveal-mask", { includeHiddenElements: true }),
  ).toBeNull();
  expect(screen.getByText("Chart result")).toBeVisible();
  expect(
    StyleSheet.flatten(screen.getByTestId("chart-reveal").props.style),
  ).not.toHaveProperty("transform");
  expect(mockWithTiming).toHaveBeenCalledTimes(1);
});

it.each([
  { inset: 0, midpoint: 118 },
  { inset: 26, midpoint: 105 },
])(
  "softens the reveal edge without moving the graph or covering its $inset-point label inset",
  ({ inset, midpoint }) => {
    mockWithTiming.mockReturnValueOnce(0.5);
    render(<Chart staticLeftInset={inset} />);
    layout();
    reactToVisibility();
    const mask = animatedStyle("chart-reveal-mask");
    expect(mask.transform).toEqual([{ translateX: midpoint }]);
    expect(mask).not.toHaveProperty("width");
    expect(
      screen.getByTestId("chart-reveal-mask-clip", {
        includeHiddenElements: true,
      }),
    ).toHaveStyle({
      left: inset,
      overflow: "hidden",
    });
    const stops = screen.UNSAFE_getAllByType(Stop);
    expect(stops[0].props.stopOpacity).toBe(0);
    expect(stops.at(-1)!.props.stopOpacity).toBe(1);
    expect(
      StyleSheet.flatten(screen.getByTestId("chart-reveal").props.style),
    ).not.toHaveProperty("transform");
    expect(screen.getByText("Chart result")).toBeTruthy();
  },
);

it("ignores completion from a previous appearance while the current reveal is running", () => {
  const finishes: Array<(finished: boolean) => void> = [];
  mockWithTiming.mockImplementation((_target, _options, finish) => {
    finishes.push(finish!);
    return 0.5;
  });
  const view = render(<Chart />);
  layout();
  reactToVisibility();
  view.rerender(<Chart active={false} />);
  reactToVisibility();
  view.rerender(<Chart />);
  reactToVisibility();
  act(() => finishes[0](true));
  expect(animatedStyle("chart-reveal-mask").transform).toEqual([
    { translateX: 118 },
  ]);
  act(() => finishes[1](true));
  expect(
    screen.queryByTestId("chart-reveal-mask", { includeHiddenElements: true }),
  ).toBeNull();
});

it("keeps trend axes/details and heatmap month labels/legend outside the animated graphs", () => {
  const viewport = {
    ready: true,
    active: true,
    viewportRef: mockViewportRef,
    scrollPosition: mockScrollPosition,
  };
  render(
    <>
      <StatsChartReveal {...viewport} testID="trends">
        <DailyTrendChart
          dailyData={[
            {
              date: "2026-05-20",
              total: 60,
              reading: 60,
              sentence_study: 0,
              voice: 0,
            },
          ]}
        />
      </StatsChartReveal>
      <StatsChartReveal {...viewport} testID="activity">
        <LearningActivityHeatmap dailyData={[]} />
      </StatsChartReveal>
    </>,
  );
  for (const text of ["Reading", "May 20, 2026", "Less", "More"])
    expect(screen.getByText(text)).toBeVisible();
  for (const label of screen.getAllByText("0m")) expect(label).toBeVisible();
  const months = within(screen.getByTestId("activity")).getAllByText(
    /^[A-Z][a-z]{2}$/,
  );
  for (const month of months) expect(month).toBeVisible();
  const masks = [
    screen.getByTestId("daily-trend-plot-mask-clip", {
      includeHiddenElements: true,
    }),
    screen.getByTestId("learning-activity-plot-mask-clip", {
      includeHiddenElements: true,
    }),
  ];
  for (const mask of masks) {
    expect(within(mask).queryAllByText(/./)).toHaveLength(0);
    expect(mask.props.pointerEvents).toBe("none");
  }
  // Only the seven rows of cells are covered, not the month labels above them.
  expect(masks[1]).toHaveStyle({ height: 95 });
});

it("keeps scrolled results visible and only replays after leaving the active period", () => {
  const view = render(<Chart />);
  layout();
  reactToVisibility();
  mockScrollPosition.value = { ...mockScrollPosition.value, y: 20 };
  view.rerender(<Chart />);
  reactToVisibility();
  mockChartBounds.pageY = -250;
  reactToVisibility();
  mockChartBounds.pageY = 50;
  reactToVisibility();
  expect(mockWithTiming).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByTestId("chart-reveal-mask", { includeHiddenElements: true }),
  ).toBeNull();

  view.rerender(<Chart active={false} />);
  reactToVisibility();
  expect(animatedStyle("chart-reveal-mask").transform).toEqual([
    { translateX: -64 },
  ]);
  view.rerender(<Chart />);
  reactToVisibility();
  expect(mockWithTiming).toHaveBeenCalledTimes(2);
});

it("finishes an in-flight reveal offscreen rather than resetting it on a fast scroll", () => {
  let finish!: (finished: boolean) => void;
  mockWithTiming.mockImplementation((_target, _options, complete) => {
    finish = complete!;
    return 0.5;
  });
  render(<Chart />);
  layout();
  reactToVisibility();
  mockChartBounds.pageY = -250;
  reactToVisibility();
  expect(animatedStyle("chart-reveal-mask").transform).toEqual([
    { translateX: 118 },
  ]);
  act(() => finish(true));
  mockChartBounds.pageY = 50;
  reactToVisibility();
  expect(mockWithTiming).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByTestId("chart-reveal-mask", { includeHiddenElements: true }),
  ).toBeNull();
});

it("keeps the finished chart on foreground without replaying or remounting it", async () => {
  const listener = jest.spyOn(AppState, "addEventListener");
  const view = render(<Chart />);
  const result = screen.getByText("Chart result");
  layout();
  reactToVisibility();
  const onChange = listener.mock.calls.find(
    ([event]) => event === "change",
  )![1] as (state: AppStateStatus) => void;
  act(() => onChange("active"));
  reactToVisibility();
  expect(mockWithTiming).toHaveBeenCalledTimes(1);
  expect(
    screen.queryByTestId("chart-reveal-mask", { includeHiddenElements: true }),
  ).toBeNull();
  expect(screen.getByText("Chart result")).toBe(result);
  await view.unmountAsync();
  expect(mockCancelAnimation).toHaveBeenCalled();
});
