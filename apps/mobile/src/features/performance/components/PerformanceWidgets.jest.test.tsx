import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import {
  DailyTrendChart,
  LearningActivityHeatmap,
  MemoryCurveChart,
  PodcastRanking,
} from "./PerformanceWidgets";

jest.mock("react-native-svg", () => ({
  Circle: "Circle",
  Path: "Path",
  Svg: "Svg",
}));

jest.mock("lucide-react-native", () => ({
  Radio: () => null,
}));

describe("PerformanceWidgets", () => {
  it("renders empty states without hiding the annual heatmap shell", () => {
    render(
      <>
        <DailyTrendChart dailyData={[]} />
        <LearningActivityHeatmap dailyData={[]} />
        <PodcastRanking channels={[]} />
        <MemoryCurveChart data={undefined} />
      </>,
    );

    expect(screen.getAllByText(">> NO_DATA_AVAILABLE")).toHaveLength(1);
    expect(screen.getByText("Less")).toBeTruthy();
    expect(screen.getByText("More")).toBeTruthy();
    expect(screen.getByText(">> NO_PODCAST_LISTENING_DATA")).toBeTruthy();
    expect(screen.getByText(">> INSUFFICIENT_DATA")).toBeTruthy();
  });

  it("renders normal and intensive podcast study time separately", () => {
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
            podcast: 180,
            podcast_normal: 60,
            podcast_intensive: 120,
          } as any,
        ]}
      />,
    );

    expect(screen.getAllByText("Podcast Normal").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Podcast Intensive").length).toBeGreaterThan(0);
    expect(screen.queryByText("Podcast")).toBeNull();
  });

  it("hides a study type when its legend item is pressed", () => {
    const view = render(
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
          } as any,
        ]}
      />,
    );

    const readingSegment = view.UNSAFE_getByProps({
      testID: "daily-trend-segment-reading",
    });
    const segmentStack = view.UNSAFE_getByProps({
      testID: "daily-trend-segment-stack",
    });
    expect(readingSegment.props.style.height).toBe("33.33333333333333%");
    expect(segmentStack.props.style.justifyContent).toBe("flex-end");

    fireEvent.press(screen.getByLabelText("Hide Reading"));

    expect(readingSegment.props.style.height).toBe("0%");
    expect(screen.getByLabelText("Show Reading").props.accessibilityState).toEqual(
      { selected: true },
    );
    expect(screen.getByText("TOTAL 15m")).toBeTruthy();
  });
});
