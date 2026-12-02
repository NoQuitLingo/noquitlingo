import { fireEvent, render, screen } from "@testing-library/react";
import type { ComponentProps } from "react";
import { describe, expect, it } from "vitest";

import StudyTimeChart from "./StudyTimeChart";

type DailyStudyItem = ComponentProps<
  typeof StudyTimeChart
>["dailyData"][number];

describe("StudyTimeChart", () => {
  it("keeps the chart frame and zero legend when the returned range is empty", () => {
    const { container } = render(<StudyTimeChart dailyData={[]} />);

    const message = screen.getByText("No time details available");
    expect(message).toBeVisible();
    expect(container.querySelector("[data-stats-chart]")).toContainElement(
      message,
    );
    for (const label of [
      "Reading",
      "Sentence",
      "Visual",
      "YouTube",
      "Voice",
      "Review",
      "Podcast Playback",
      "Podcast Intensive Listening",
    ]) {
      expect(screen.getByText(label)).toBeVisible();
    }
    expect(screen.getAllByText("0m")).toHaveLength(9);
    expect(
      container.querySelectorAll('[class*="bg-data-studyTime-"]'),
    ).toHaveLength(8);
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("renders YouTube and podcast study time as separate series", () => {
    const { container } = render(
      <StudyTimeChart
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
          } satisfies DailyStudyItem,
        ]}
      />,
    );

    expect(screen.getAllByText("YouTube").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Podcast Playback").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText("Podcast Intensive Listening").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText("Podcast")).toBeNull();
    expect(container.querySelector(".bg-data-studyTime-youtube")).toBeTruthy();
    expect(container.querySelector(".overflow-x-auto")).toHaveClass(
      "no-scrollbar",
    );
  });

  it("keeps Sentence and Article detail inside one Review series", () => {
    render(
      <StudyTimeChart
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
          } satisfies DailyStudyItem,
        ]}
      />,
    );

    expect(screen.getAllByRole("button", { name: /^Hide / })).toHaveLength(8);
    expect(screen.getAllByText("Review").length).toBeGreaterThan(0);
    expect(screen.queryByText("Sentence Review")).toBeNull();
    expect(screen.queryByText("Article Review")).toBeNull();
  });

  it("keeps the shorter compact label next to a multi-unit listening duration", () => {
    const seconds = 123 * 3600 + 45 * 60;
    render(
      <StudyTimeChart
        dailyData={[
          {
            date: "2026-06-07",
            total: seconds,
            podcast_intensive: seconds,
            reading: 0,
            voice: 0,
            sentence_study: 0,
          },
        ]}
      />,
    );

    expect(
      screen.getByText("Podcast Intensive").parentElement,
    ).toHaveTextContent("123h 45m");
    expect(
      screen.getByRole("button", { name: "Hide Podcast Intensive Listening" }),
    ).toBeVisible();
  });

  it("keeps long tooltip labels separated from values", () => {
    render(
      <StudyTimeChart
        dailyData={[
          {
            date: "2026-06-07",
            total: 333 * 60,
            reading: 0,
            visual_reading: 3 * 60,
            youtube: 0,
            sentence_study: 0,
            voice: 0,
            review: 0,
            podcast: 330 * 60,
            podcast_normal: 330 * 60,
            podcast_intensive: 0,
          } satisfies DailyStudyItem,
        ]}
      />,
    );

    fireEvent.mouseEnter(
      screen.getByRole("button", { name: /view study details/i }),
    );

    const tooltipLabel = screen
      .getAllByText("Podcast Intensive Listening")
      .find((node) => node.closest('[aria-hidden="true"]'));
    const tooltipValue = screen
      .getAllByText("0m")
      .find((node) => node.closest('[aria-hidden="true"]'));

    expect(tooltipLabel?.closest("div")).toHaveClass("gap-3");
    expect(tooltipValue).toHaveClass("tabular-nums");
  });

  it("hides a study type when its legend item is clicked", () => {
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
            podcast_normal: 60,
            podcast_intensive: 120,
          } satisfies DailyStudyItem,
        ]}
      />,
    );

    const readingSegment = container.querySelector(
      ".bg-data-studyTime-reading",
    );
    expect(readingSegment).toHaveStyle({ height: "33.33333333333333%" });

    fireEvent.click(screen.getByRole("button", { name: "Hide Reading" }));

    expect(readingSegment).toHaveStyle({ height: "0%" });
    expect(
      screen.getByRole("button", { name: "Show Reading" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText("TOTAL 15m")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Show Reading" })).toHaveClass(
      "opacity-45",
    );
  });

  it("keeps manual horizontal scroll on updates until the chart visit changes", async () => {
    const days = (count: number): DailyStudyItem[] =>
      Array.from({ length: count }, (_, index) => ({
        date: `2026-05-${String(index + 1).padStart(2, "0")}`,
        total: 60,
        reading: 60,
        voice: 0,
        sentence_study: 0,
      }));
    const { container, rerender } = render(
      <StudyTimeChart dailyData={days(1)} visitKey="day" />,
    );
    const scroller =
      container.querySelector<HTMLDivElement>(".overflow-x-auto")!;
    let width = 640;
    Object.defineProperties(scroller, {
      clientWidth: { value: 320 },
      scrollWidth: { get: () => width },
    });
    const nextFrame = () =>
      new Promise<void>((resolve) =>
        window.requestAnimationFrame(() => resolve()),
      );
    await nextFrame();
    expect(scroller.scrollLeft).toBe(320);
    fireEvent.scroll(scroller); // the initial programmatic alignment
    width = 704;
    rerender(<StudyTimeChart dailyData={days(2)} visitKey="day" />);
    await nextFrame();
    expect(scroller.scrollLeft).toBe(384);

    scroller.scrollLeft = 100;
    fireEvent.scroll(scroller);
    width = 768;
    rerender(<StudyTimeChart dailyData={days(3)} visitKey="day" />);
    await nextFrame();
    expect(scroller.scrollLeft).toBe(100);

    rerender(<StudyTimeChart dailyData={days(3)} visitKey="week" />);
    await nextFrame();
    expect(scroller.scrollLeft).toBe(448);
  });

  it("switches Week and Month scale values from thousands of minutes to hours", () => {
    render(
      <StudyTimeChart
        dailyData={[
          {
            date: "2026-07-28",
            label: "Jul 2026",
            total: 3000 * 60,
            reading: 1500 * 60,
            sentence_study: 1000 * 60,
            voice: 500 * 60,
          } satisfies DailyStudyItem,
        ]}
      />,
    );

    expect(screen.getByText("TOTAL 50h")).toBeInTheDocument();
    expect(screen.queryByText("3000m")).not.toBeInTheDocument();

    fireEvent.mouseEnter(
      screen.getByRole("button", { name: /view study details/i }),
    );
    expect(screen.getAllByText("50h").length).toBeGreaterThanOrEqual(2);
  });
});
