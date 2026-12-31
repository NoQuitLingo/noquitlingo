import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react-native";
import { ScrollView, VirtualizedList, StyleSheet } from "react-native";
import { createI18nRuntime } from "@noquitlingo/i18n";
import { I18nProvider } from "@noquitlingo/i18n/react";

import { colorTokensByTheme, rgbaToken } from "../../../styles/tokens";
import { StatsChartRevealPlot } from "./StatsChartReveal";
import { PerformanceRefreshNotice } from "./PerformanceRefreshNotice";
import {
  DailyTrendChart,
  LearningActivityHeatmap,
  MemoryCurveChart,
  PodcastRanking,
  type DailyStudyEntry,
} from "./PerformanceWidgets";

const collectPodcastBarWidths = (node: any): string[] => {
  if (!node || typeof node !== "object") return [];

  const style = StyleSheet.flatten(node.props?.style);
  const widths =
    style &&
    typeof style.width === "string" &&
    typeof style.backgroundColor === "string"
      ? [style.width]
      : [];

  const children = Array.isArray(node.children) ? node.children : [];
  return widths.concat(children.flatMap(collectPodcastBarWidths));
};

jest.mock("react-native-svg", () => ({
  Circle: "Circle",
  Path: "Path",
  Svg: "Svg",
}));

jest.mock("lucide-react-native", () => ({
  Headphones: () => null,
  Radio: () => null,
}));

const STUDY_TIME_LABELS = [
  "Reading",
  "Sentence",
  "Visual",
  "YouTube",
  "Voice",
  "Review",
  "Podcast Playback",
  "Podcast Intensive",
];

describe("PerformanceWidgets", () => {
  it("shows a details failure and retry without promising a summary", () => {
    const onRetry = jest.fn();

    render(
      <PerformanceRefreshNotice
        kind="details"
        showingSavedData={false}
        onRetry={onRetry}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Couldn’t load detailed stats",
    );
    expect(screen.queryByText(/Your summary is still available/)).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it.each([1, 60])(
    "aligns a %s-day chart only during initial geometry settlement, never over a user's scroll",
    (days) => {
      const dailyData = Array.from({ length: days }, (_, index) => ({
        date: new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10),
        total: 60,
        reading: 60,
        sentence_study: 0,
        voice: 0,
      }));
      const view = render(<DailyTrendChart dailyData={dailyData} />);
      const chartScroll = () => view.UNSAFE_getByType(ScrollView);
      const native = chartScroll().props.ref.current;
      const toEnd = jest.spyOn(native, "scrollToEnd");
      const toStart = jest.spyOn(native, "scrollTo");
      // Native scrollToEnd also resolves fitting ranges to x=0.
      const alignment = toEnd;
      try {
        fireEvent(chartScroll(), "contentSizeChange", 0, 0);
        expect(alignment).not.toHaveBeenCalled();
        fireEvent(chartScroll(), "contentSizeChange", 600, 160);
        fireEvent(chartScroll(), "contentSizeChange", 600, 160);
        expect(alignment).toHaveBeenCalledTimes(1);
        fireEvent(chartScroll(), "contentSizeChange", 630, 160);
        expect(alignment).toHaveBeenCalledTimes(2);

        fireEvent(chartScroll(), "scrollBeginDrag", {
          nativeEvent: { contentOffset: { x: 120, y: 0 } },
        });
        fireEvent(chartScroll(), "contentSizeChange", 700, 160);
        view.rerender(
          <DailyTrendChart
            dailyData={dailyData.map((day) => ({
              ...day,
              total: 120,
              reading: 120,
            }))}
          />,
        );
        fireEvent(chartScroll(), "contentSizeChange", 750, 160);
        expect(alignment).toHaveBeenCalledTimes(2);
        expect(toStart).not.toHaveBeenCalled();
      } finally {
        toEnd.mockRestore();
        toStart.mockRestore();
      }
    },
  );
  it("renders empty states without hiding the annual heatmap shell", () => {
    render(
      <>
        <DailyTrendChart dailyData={[]} />
        <LearningActivityHeatmap dailyData={[]} />
        <PodcastRanking channels={[]} />
        <MemoryCurveChart data={undefined} />
      </>,
    );

    expect(screen.getAllByText("No time details available")).toHaveLength(1);
    const details = within(screen.getByTestId("daily-trend-activity-details"));
    for (const label of STUDY_TIME_LABELS) {
      expect(details.getByText(label)).toBeVisible();
    }
    expect(details.getAllByText("0m")).toHaveLength(STUDY_TIME_LABELS.length);
    expect(details.getAllByTestId(/^daily-trend-swatch-/)).toHaveLength(
      STUDY_TIME_LABELS.length,
    );
    expect(details.getByTestId("daily-trend-swatch-reading")).toHaveStyle({
      backgroundColor: colorTokensByTheme.light.data.studyTimeReading,
    });
    expect(screen.queryByText(/^TOTAL /)).toBeNull();
    expect(screen.getByText("Less")).toBeTruthy();
    expect(screen.getByText("More")).toBeTruthy();
    expect(screen.getByText("No podcast listening data")).toBeTruthy();
    expect(screen.getByText(">> INSUFFICIENT_DATA")).toBeTruthy();
  });

  it("renders YouTube and podcast study time as separate series", () => {
    render(
      <DailyTrendChart
        dailyData={[
          {
            date: "2026-05-20",
            total: 960,
            reading: 300,
            visual_reading: 120,
            youtube: 60,
            sentence_study: 180,
            voice: 60,
            review: 60,
            podcast: 180,
            podcast_normal: 60,
            podcast_intensive: 120,
          },
        ]}
      />,
    );

    expect(screen.getAllByText("YouTube").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Podcast Playback").length).toBeGreaterThan(0);
    expect(screen.getByText("Podcast Intensive")).toBeTruthy();
    expect(
      screen.getByTestId("daily-trend-segment-youtube").props.style,
    ).toMatchObject({
      backgroundColor: colorTokensByTheme.light.data.studyTimeYoutube,
      height: "6.25%",
    });
    expect(screen.queryByText("Podcast")).toBeNull();
  });

  it("keeps Sentence and Article detail inside one Review series", () => {
    render(
      <DailyTrendChart
        dailyData={[
          {
            date: "2026-08-23",
            total: 180,
            reading: 0,
            sentence_study: 0,
            voice: 0,
            sentence_review: 60,
            article_review: 120,
            review: 180,
          },
        ]}
      />,
    );

    expect(screen.getAllByText("Review")).toHaveLength(1);
    expect(screen.queryByText("Sentence Review")).toBeNull();
    expect(screen.queryByText("Article Review")).toBeNull();
  });

  it("shows a single set of activity labels with times and no legend toggles", () => {
    render(
      <DailyTrendChart
        dailyData={[
          {
            date: "2026-05-20",
            total: 900,
            reading: 300,
            visual_reading: 120,
            sentence_study: 180,
            voice: 60,
            review: 60,
            podcast_normal: 60,
            podcast_intensive: 120,
          },
        ]}
      />,
    );

    expect(screen.queryAllByLabelText(/^(Hide|Show) /)).toHaveLength(0);
    // Empty activity types keep their detail label, not zero-height host nodes.
    expect(screen.queryByTestId("daily-trend-segment-youtube")).toBeNull();
    for (const label of STUDY_TIME_LABELS) {
      expect(screen.getAllByText(label)).toHaveLength(1);
    }
    expect(screen.getByText("5m")).toBeTruthy();
    expect(screen.getByText("3m")).toBeTruthy();
    expect(screen.getByText("TOTAL 15m")).toBeTruthy();
    expect(screen.getByTestId("daily-trend-segment-reading")).toHaveStyle({
      height: "33.33333333333333%",
    });
    expect(screen.getByTestId("daily-trend-segment-stack")).toHaveStyle({
      maxWidth: 32,
      justifyContent: "flex-end",
    });
  });

  it("reserves normal layout space for the maximum label above a full-height bar", () => {
    render(
      <DailyTrendChart
        dailyData={[
          {
            date: "2026-10-05",
            total: 2013,
            reading: 1230,
            sentence_study: 735,
            voice: 0,
            podcast_normal: 48,
          },
        ]}
      />,
    );

    // A narrow absolute y-axis gutter let the full-height weekly bar paint
    // over the end of this label. Native geometry is verified separately.
    const maximum = screen.getByText("33m");
    expect(maximum.props.className.split(/\s+/)).not.toContain("absolute");
    expect(
      screen.getByLabelText("View study details for Oct 5, 2026"),
    ).toBeTruthy();
  });

  it("formats 3000 minutes (50 hours) with hours and minutes in daily trend", () => {
    render(
      <DailyTrendChart
        dailyData={[
          {
            date: "2026-07-28",
            label: "Marathon Study Day",
            total: 180000, // 3000 minutes = 180000 seconds
            reading: 90000,
            sentence_study: 60000,
            voice: 30000,
          },
        ]}
      />,
    );

    expect(screen.getByText("TOTAL 50h")).toBeTruthy();
  });

  it("formats mixed hour+minute durations in daily trend", () => {
    render(
      <DailyTrendChart
        dailyData={[
          {
            date: "2026-07-28",
            total: 3661, // 1h 1m 1s
            reading: 1200,
            sentence_study: 1200,
            voice: 1261,
          },
        ]}
      />,
    );

    expect(screen.getByText("TOTAL 1h 1m")).toBeTruthy();
  });

  it("selects the latest bar in the same commit that introduces trend data", () => {
    const commits: Array<{
      hasTrendData: boolean;
      hasSelectedDetails: boolean;
    }> = [];
    let view: ReturnType<typeof render> | undefined;
    const renderChart = (dailyData: DailyStudyEntry[]) => (
      <React.Profiler
        id="daily-trend-selection"
        onRender={() => {
          if (!view) return;
          commits.push({
            hasTrendData: Boolean(
              view.queryByLabelText("View study details for Latest"),
            ),
            hasSelectedDetails: view.queryAllByText("Latest").length > 0,
          });
        }}
      >
        <DailyTrendChart dailyData={dailyData} />
      </React.Profiler>
    );

    view = render(renderChart([]));
    commits.length = 0;
    view.rerender(
      renderChart([
        {
          date: "2026-05-20",
          label: "Latest",
          total: 900,
          reading: 300,
          sentence_study: 180,
          voice: 60,
        },
      ]),
    );

    expect(commits.some((commit) => commit.hasTrendData)).toBe(true);
    expect(commits).toEqual(
      expect.not.arrayContaining([
        { hasTrendData: true, hasSelectedDetails: false },
      ]),
    );
  });

  it("reserves right inset for the default latest selected trend bar", () => {
    const dailyData = Array.from({ length: 60 }, (_, index) => ({
      date: `2026-01-${String(index + 1).padStart(2, "0")}`,
      total: 900,
      reading: 300,
      visual_reading: 120,
      sentence_study: 180,
      voice: 60,
      review: 60,
      podcast_normal: 60,
      podcast_intensive: 120,
    }));

    render(<DailyTrendChart dailyData={dailyData} />);
    const chartContent = screen.getByTestId("daily-trend-plot");
    const rawScrollableWidth =
      dailyData.length * 8 + (dailyData.length - 1) * 3;

    expect(chartContent?.props.style).toEqual(
      expect.objectContaining({ paddingRight: 10 }),
    );
    expect(chartContent).toHaveStyle({
      minWidth: rawScrollableWidth + 19,
      flexGrow: 1,
    });
    expect(
      screen.UNSAFE_getByType(ScrollView).props.contentContainerStyle,
    ).toEqual({
      flexGrow: 1,
    });
  });

  it("keeps mounted heatmap month labels readable on one line", () => {
    jest.useFakeTimers();
    // The last week itself starts August, so its label is in the initial batch.
    jest.setSystemTime(new Date("2026-08-06T12:00:00"));
    try {
      render(<LearningActivityHeatmap dailyData={[]} />);
      const monthLabel = screen.getByText("Aug");
      const monthLabelStyle = StyleSheet.flatten(monthLabel.props.style);
      expect(monthLabel.props.numberOfLines).toBe(1);
      expect(monthLabelStyle.minWidth).toBeGreaterThanOrEqual(28);
    } finally {
      jest.useRealTimers();
    }
  });

  it("keeps the latest activity cell clear of the trailing edge", () => {
    const view = render(
      <LearningActivityHeatmap
        dailyData={[
          {
            date: "2026-06-07",
            total: 333 * 60,
            reading: 333 * 60,
            sentence_study: 0,
            voice: 0,
          },
        ]}
      />,
    );

    const list = view.UNSAFE_getByType(VirtualizedList);
    expect(list.props.contentContainerStyle).toMatchObject({
      paddingEnd: 20,
    });
    expect(
      list.props.data
        .flatMap((week: { column: unknown[] }) => week.column)
        .filter(Boolean),
    ).toHaveLength(365);
    expect(list.props.initialScrollIndex).toBe(list.props.data.length - 1);
    expect(list.props.initialNumToRender).toBe(1);
    expect(list.props.maxToRenderPerBatch).toBe(1);
    expect(screen.getAllByRole("button").length).toBeLessThanOrEqual(7);
    expect(list.props.getItemLayout(list.props.data, 2)).toEqual({
      index: 2,
      offset: 54,
      length: 14,
    });
  });

  it.each([
    { dragged: false, x: 488, width: 300 },
    // Android at 3x: one physical pixel of the preceding week's gap is
    // onscreen. The list reports weeks 33–52 and sends no further scroll.
    { dragged: false, x: 488 - 1 / 3, width: 300 + 1 / 3 },
    // An early drag leaves one pixel of week 10's actual cells visible.
    { dragged: true, x: 177 - 1 / 3, width: 290 },
  ])(
    "holds the heatmap reveal until all visible cells are laid out (x: $x, early drag: $dragged)",
    ({ dragged, x, width }) => {
      const view = render(<LearningActivityHeatmap dailyData={[]} />);
      const list = view.UNSAFE_getByType(VirtualizedList);
      const weekCount = list.props.data.length;
      fireEvent(list, "layout", {
        nativeEvent: { layout: { width, height: 120 } },
      });
      if (dragged) {
        fireEvent(list, "scrollBeginDrag");
      } else {
        // A transient end-alignment overshoot is not an empty, ready viewport.
        fireEvent(list, "scroll", {
          nativeEvent: {
            contentOffset: { x: 1000, y: 0 },
            layoutMeasurement: { width, height: 120 },
          },
        });
        expect(view.UNSAFE_getByType(StatsChartRevealPlot).props.ready).toBe(
          false,
        );
      }
      fireEvent(list, "scroll", {
        nativeEvent: {
          contentOffset: { x, y: 0 },
          layoutMeasurement: { width, height: 120 },
        },
      });
      const first = dragged ? 10 : weekCount - 20;
      const count = dragged ? 22 : 20;
      const showWeeks = (length: number) =>
        fireEvent(list, "viewableItemsChanged", {
          viewableItems: Array.from({ length }, (_, offset) => ({
            index: first + offset,
            isViewable: true,
          })),
          changed: [],
        });
      showWeeks(4);
      const plot = () => view.UNSAFE_getByType(StatsChartRevealPlot);
      expect(plot().props.ready).toBe(false);
      showWeeks(count);
      // Viewability includes placeholder weeks, not just committed native cells.
      expect(plot().props.ready).toBe(false);
      const acknowledgeWeek = (index: number) => {
        const week = list.props.renderItem({
          item: list.props.data[index],
          index,
        });
        act(() => week.props.onCellsLayout(index, true));
      };
      for (let index = first + 1; index < first + count; index += 1)
        acknowledgeWeek(index);
      expect(plot().props.ready).toBe(false);
      acknowledgeWeek(first);
      expect(plot().props.ready).toBe(true);
      if (!dragged) {
        fireEvent(list, "scroll", {
          nativeEvent: {
            contentOffset: { x: 0, y: 0 },
            layoutMeasurement: { width, height: 120 },
          },
        });
        expect(plot().props).toMatchObject({
          ready: true,
          maskHeight: 95,
          staticLeftInset: 26,
        });
      }
    },
  );

  it("selects an accessible activity day and shows its exact minutes", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-08-27T12:00:00"));

    try {
      render(
        <LearningActivityHeatmap
          dailyData={[
            {
              date: "2026-08-25",
              total: 95 * 60,
              reading: 95 * 60,
              sentence_study: 0,
              voice: 0,
            },
            {
              date: "2026-08-26",
              total: 120 * 60,
              reading: 120 * 60,
              sentence_study: 0,
              voice: 0,
            },
            {
              date: "2026-08-27",
              total: 180 * 60,
              reading: 180 * 60,
              sentence_study: 0,
              voice: 0,
            },
          ]}
        />,
      );

      const day = screen.getByRole("button", {
        name: "Aug 25, 2026, 95 minutes studied",
      });
      fireEvent.press(day);

      expect(day.props.accessibilityState).toEqual({ selected: true });
      expect(screen.getByText("Aug 25, 2026")).toBeTruthy();
      expect(screen.getByText("1h 35m")).toBeTruthy();
      expect(
        screen.queryByText(
          "Colors show how much you studied each day compared with your other study days.",
        ),
      ).toBeNull();
      expect(screen.getByText("Less")).toBeTruthy();
      expect(screen.getByText("More")).toBeTruthy();
      expect(screen.queryByText("1\u2013108 min")).toBeNull();
      expect(
        StyleSheet.flatten(
          screen.getByTestId("learning-activity-legend-items").props.style,
        ),
      ).toMatchObject({ flexDirection: "row", flexWrap: "nowrap" });
    } finally {
      jest.useRealTimers();
    }
  });

  it("selects a day without reformatting the whole calendar", () => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-08-27T12:00:00"));
    // JS exposes an accessor even though TypeScript models Intl.format as a method.
    const formatGetter = jest.spyOn(
      Intl.DateTimeFormat.prototype as { readonly format: unknown },
      "format",
      "get",
    );
    try {
      const data: DailyStudyEntry[] = [];
      const view = render(<LearningActivityHeatmap dailyData={data} />);
      expect(screen.getAllByRole("button").length).toBeLessThanOrEqual(28);
      expect(formatGetter.mock.calls.length).toBeGreaterThan(20);
      expect(formatGetter.mock.calls.length).toBeLessThan(100);
      const list = view.UNSAFE_getByType(VirtualizedList);
      const initialWeeks = list.props.data as unknown[];
      const renderWeek = list.props.renderItem;
      formatGetter.mockClear();
      fireEvent.press(
        screen.getByRole("button", { name: "Aug 25, 2026, 0 minutes studied" }),
      );
      expect(formatGetter).toHaveBeenCalledTimes(1);
      expect(screen.getByText("Aug 25, 2026")).toBeTruthy();
      expect(list.props.renderItem).toBe(renderWeek);
      expect(
        (list.props.data as unknown[]).filter(
          (week, index) => week !== initialWeeks[index],
        ),
      ).toHaveLength(1);
      formatGetter.mockClear();
      view.rerender(<LearningActivityHeatmap dailyData={data} />);
      expect(formatGetter).not.toHaveBeenCalled();
      fireEvent.press(
        screen.getByRole("button", { name: "Aug 26, 2026, 0 minutes studied" }),
      );
      expect(formatGetter).toHaveBeenCalledTimes(1);
      expect(screen.getAllByRole("button", { selected: true })).toHaveLength(1);
    } finally {
      formatGetter.mockRestore();
      jest.useRealTimers();
    }
  });

  it("refreshes selected-day details and accessible copy on data/locale changes", async () => {
    const en = await createI18nRuntime({ locale: "en-US" });
    const zh = await createI18nRuntime({ locale: "zh-CN" });
    jest.useFakeTimers();
    jest.setSystemTime(new Date("2026-08-27T12:00:00"));
    try {
      let data: DailyStudyEntry[] = [
        {
          date: "2026-08-25",
          total: 95 * 60,
          reading: 95 * 60,
          sentence_study: 0,
          voice: 0,
        },
      ];
      const view = render(
        <I18nProvider runtime={en}>
          <LearningActivityHeatmap dailyData={data} />
        </I18nProvider>,
      );
      fireEvent.press(
        screen.getByRole("button", {
          name: "Aug 25, 2026, 95 minutes studied",
        }),
      );
      data = [{ ...data[0], total: 60 * 60, reading: 60 * 60 }];
      view.rerender(
        <I18nProvider runtime={en}>
          <LearningActivityHeatmap dailyData={data} />
        </I18nProvider>,
      );
      expect(
        screen.getByRole("button", {
          name: "Aug 25, 2026, 60 minutes studied",
          selected: true,
        }),
      ).toBeTruthy();
      expect(screen.getByText("1h")).toBeTruthy();
      view.rerender(
        <I18nProvider runtime={zh}>
          <LearningActivityHeatmap dailyData={data} />
        </I18nProvider>,
      );
      expect(
        screen.queryByLabelText("Aug 25, 2026, 60 minutes studied"),
      ).toBeNull();
      expect(screen.getAllByRole("button").length).toBeLessThanOrEqual(28);
      expect(screen.getAllByRole("button", { selected: true })).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it("shows sub-minute positive podcast listening time in seconds", () => {
    render(
      <PodcastRanking
        channels={[
          {
            feed_id: 16,
            title: "Huberman Lab",
            total_seconds: 20,
            total_minutes: 0,
          },
          {
            feed_id: 17,
            title: "Latent Space: The AI Engineer Podcast",
            total_seconds: 15,
            total_minutes: 0,
          },
        ]}
      />,
    );

    expect(screen.getByText("35s total")).toBeTruthy();
    expect(screen.getByText("20s")).toBeTruthy();
    expect(screen.getByText("15s")).toBeTruthy();
    expect(screen.queryByText("0m")).toBeNull();
  });

  it("formats 3000 minutes (50 hours) with hours and minutes", () => {
    render(
      <PodcastRanking
        channels={[
          {
            feed_id: 19,
            title: "Long Running Podcast",
            total_seconds: 3000 * 60, // 3000 minutes = 180000 seconds
            total_minutes: 3000,
          },
        ]}
      />,
    );

    expect(screen.getByText("50h total")).toBeTruthy();
    expect(screen.getByText("50h")).toBeTruthy();
  });

  it("formats mixed hour+minute durations in podcast ranking", () => {
    render(
      <PodcastRanking
        channels={[
          {
            feed_id: 20,
            title: "Podcast with 1h 30m",
            total_seconds: 1 * 3600 + 30 * 60,
            total_minutes: 90,
          },
          {
            feed_id: 21,
            title: "Podcast with 2h 15m",
            total_seconds: 2 * 3600 + 15 * 60,
            total_minutes: 135,
          },
        ]}
      />,
    );

    expect(screen.getByText("3h 45m total")).toBeTruthy();
    expect(screen.getByText("1h 30m")).toBeTruthy();
    expect(screen.getByText("2h 15m")).toBeTruthy();
  });

  it("uses the compact podcast favorites row language for channel rankings", () => {
    const title = "Latent Space: The AI Engineer Podcast";

    render(
      <PodcastRanking
        channels={[
          {
            feed_id: 18,
            title,
            total_seconds: 65 * 60,
            total_minutes: 65,
          },
        ]}
      />,
    );

    const row = screen.getByTestId("podcast-ranking-row-18");
    const artwork = screen.getByTestId("podcast-ranking-artwork-18");
    const badge = screen.getByTestId("podcast-ranking-badge-18");

    expect(StyleSheet.flatten(row.props.style)).toMatchObject({
      alignItems: "flex-start",
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.surface.canvasRgb,
        0.4,
      ),
      borderBottomColor: colorTokensByTheme.light.border.subtle,
      borderBottomWidth: StyleSheet.hairlineWidth,
      flexDirection: "row",
      minHeight: 96,
    });
    expect(StyleSheet.flatten(artwork.props.style)).toMatchObject({
      borderRadius: 10,
      height: 80,
      width: 80,
    });
    const badgeStyle = StyleSheet.flatten(badge.props.style);
    expect(badgeStyle).toMatchObject({
      bottom: 5,
      height: 24,
      end: 5,
      width: 24,
    });
    expect(badgeStyle.borderColor).toBeUndefined();
    expect(badgeStyle.borderWidth).toBeUndefined();
    expect(screen.getByText(title).props.numberOfLines).toBe(2);
    expect(screen.getByText("100.0% of total")).toBeTruthy();
  });

  it("uses a compressed podcast ranking scale so mid-ranked channels remain distinct", () => {
    const view = render(
      <PodcastRanking
        channels={[
          {
            feed_id: 1,
            title: "50 Hour Channel",
            total_seconds: 50 * 60 * 60,
            total_minutes: 3000,
          },
          {
            feed_id: 2,
            title: "Two Hour Channel",
            total_seconds: 2 * 60 * 60,
            total_minutes: 120,
          },
          {
            feed_id: 3,
            title: "Thirty Minute Channel",
            total_seconds: 30 * 60,
            total_minutes: 30,
          },
          {
            feed_id: 4,
            title: "Twenty Second Channel",
            total_seconds: 20,
            total_minutes: 0,
          },
        ]}
      />,
    );

    expect(collectPodcastBarWidths(view.toJSON())).toEqual([
      "100%",
      "20%",
      "10%",
      "3%",
    ]);
  });

  it("loads podcast ranking covers through the backend feed thumbnail", () => {
    render(
      <PodcastRanking
        channels={[
          {
            feed_id: 21,
            title: "Cached Mobile Cover",
            image_url: "https://images.example.com/direct-mobile-cover.jpg",
            total_seconds: 60,
            total_minutes: 1,
          },
        ]}
      />,
    );

    const image = screen.getByTestId("podcast-artwork-image");
    const source = image.props.source as { uri: string };

    expect(source.uri).not.toBe(
      "https://images.example.com/direct-mobile-cover.jpg",
    );
    expect(source.uri).toContain("/api/podcast/feed/21/artwork?variant=thumb");
    expect(screen.getByText("Cached Mobile Cover")).toBeTruthy();
    expect(screen.queryByTestId("podcast-artwork-fallback")).toBeNull();
  });

  it("shows an intentional fallback when a podcast ranking cover fails", () => {
    render(
      <PodcastRanking
        channels={[
          {
            feed_id: 22,
            title: "Unavailable Mobile Cover",
            image_url:
              "https://images.example.com/unavailable-mobile-cover.jpg",
            total_seconds: 60,
            total_minutes: 1,
          },
        ]}
      />,
    );

    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");

    expect(screen.queryByTestId("podcast-artwork-image")).toBeNull();
    expect(screen.getByTestId("podcast-artwork-fallback")).toBeTruthy();
    expect(screen.getByText("Unavailable Mobile Cover")).toBeTruthy();
  });
});
