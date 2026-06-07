import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import StudyTimeChart from "./StudyTimeChart";

describe("StudyTimeChart", () => {
  it("renders normal and intensive podcast study time separately", () => {
    const { container } = render(
      <StudyTimeChart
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
    expect(container.querySelector(".overflow-x-auto")).toHaveClass(
      "no-scrollbar",
    );
  });
});
