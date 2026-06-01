import React from "react";
import { render, screen } from "@testing-library/react-native";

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
});
