import { createElement, useMemo } from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createI18nRuntime, createLocaleFormatter } from "@lumoralingo/i18n";
import { I18nProvider } from "@lumoralingo/i18n/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { durationCalls, calendarRenders } = vi.hoisted(() => ({
  durationCalls: vi.fn(),
  calendarRenders: vi.fn(),
}));

// Keep the real calendar and locale runtime. Count the expensive work at its
// actual call site rather than substituting a one-cell calendar fixture.
vi.mock("react-activity-calendar", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("react-activity-calendar")>();
  return {
    ...actual,
    ActivityCalendar: (
      props: Parameters<typeof actual.ActivityCalendar>[0],
    ) => {
      calendarRenders();
      return createElement(actual.ActivityCalendar, props);
    },
  };
});
vi.mock("@lumoralingo/i18n/react", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("@lumoralingo/i18n/react")>();
  return {
    ...actual,
    useI18n: () => {
      const { formatter: baseFormatter, ...value } = actual.useI18n();
      const formatter = useMemo(
        () => ({
          ...baseFormatter,
          formatDuration: (
            ...args: Parameters<typeof baseFormatter.formatDuration>
          ) => {
            durationCalls(...args);
            return baseFormatter.formatDuration(...args);
          },
        }),
        [baseFormatter],
      );
      return { ...value, formatter };
    },
  };
});

import StudyContributionGraph from "./StudyContributionGraph";

const getDateKeyDaysAgo = (daysAgo: number): string => {
  const date = new Date();
  date.setDate(date.getDate() - daysAgo);
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

describe("StudyContributionGraph", () => {
  beforeEach(() => {
    durationCalls.mockClear();
    calendarRenders.mockClear();
    vi.stubGlobal("CSS", {
      ...(globalThis.CSS ?? {}),
      supports: () => true,
    });
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    });
    vi.stubGlobal(
      "ResizeObserver",
      vi.fn().mockImplementation(function () {
        return {
          disconnect: vi.fn(),
          observe: vi.fn(),
          unobserve: vi.fn(),
        };
      }),
    );
    Object.defineProperty(SVGElement.prototype, "getBBox", {
      configurable: true,
      value: () => ({ x: 0, y: 0, width: 10, height: 10 }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not initialize 365 detailed tooltips when the year is mounted", () => {
    const { container } = render(
      <StudyContributionGraph
        dailyData={[{ date: getDateKeyDaysAgo(0), total: 180 * 60 }]}
      />,
    );

    expect(container.querySelectorAll("rect[data-date]")).toHaveLength(365);
    expect(durationCalls).not.toHaveBeenCalled();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("shares one tooltip and does not redraw the calendar as the pointer changes days", async () => {
    const today = getDateKeyDaysAgo(0);
    const yesterday = getDateKeyDaysAgo(1);
    const { container } = render(
      <StudyContributionGraph
        dailyData={[
          { date: today, total: 180 * 60 },
          { date: yesterday, total: 60 },
        ]}
      />,
    );
    const renderCount = calendarRenders.mock.calls.length;
    const day = container.querySelector(`rect[data-date="${today}"]`)!;
    const previousDay = container.querySelector(
      `rect[data-date="${yesterday}"]`,
    )!;
    fireEvent.pointerMove(day);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("3h");
    expect(day).toHaveAttribute(
      "aria-describedby",
      screen.getByRole("tooltip").id,
    );
    fireEvent.pointerMove(previousDay);
    await waitFor(() =>
      expect(screen.getByRole("tooltip")).toHaveTextContent("1m"),
    );
    expect(screen.getAllByRole("tooltip")).toHaveLength(1);
    expect(day).not.toHaveAttribute("aria-describedby");
    expect(calendarRenders).toHaveBeenCalledTimes(renderCount);
    expect(durationCalls.mock.calls.length).toBeLessThan(5);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(previousDay).not.toHaveAttribute("aria-describedby");
  });

  it("provides one tab stop, keyboard day navigation, and touch/click details", async () => {
    const today = getDateKeyDaysAgo(0);
    const formatter = createLocaleFormatter("en-US");
    const { container } = render(
      <StudyContributionGraph dailyData={[{ date: today, total: 120 }]} />,
    );
    const user = userEvent.setup();
    const latest = screen.getByRole("button", {
      name: formatter.formatCalendarDate(today),
    });
    expect(container.querySelectorAll('rect[tabindex="0"]')).toHaveLength(1);
    await user.tab();
    expect(latest).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent("2m");
    await user.keyboard("{ArrowLeft}");
    const previousWeek = screen.getByRole("button", {
      name: formatter.formatCalendarDate(getDateKeyDaysAgo(7)),
    });
    expect(previousWeek).toHaveFocus();
    expect(container.querySelectorAll('rect[tabindex="0"]')).toHaveLength(1);
    await user.keyboard("{End}{Escape}");
    expect(latest).toHaveFocus();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    fireEvent.click(latest);
    expect(await screen.findByRole("tooltip")).toHaveTextContent("2m");
    await user.tab();
    await waitFor(() =>
      expect(screen.queryByRole("tooltip")).not.toBeInTheDocument(),
    );
  });

  it("does not reopen after Escape when removing the tooltip exposes a day under a stationary pointer", async () => {
    const { container } = render(<StudyContributionGraph dailyData={[]} />);
    const day = container.querySelector("rect[data-date]")!;
    fireEvent.click(day);
    await screen.findByRole("tooltip");
    fireEvent.keyDown(document, { key: "Escape" });
    // Chromium emits boundary events when the portal disappears underneath the
    // pointer. Only a new pointer movement should start inspecting another day.
    fireEvent.pointerOver(day);
    expect(
      screen.queryByRole("tooltip", { hidden: true }),
    ).not.toBeInTheDocument();
    fireEvent.pointerMove(day);
    expect(await screen.findByRole("tooltip")).toBeInTheDocument();
  });

  it("preserves one roving tab stop when a refresh rolls the calendar into a new day", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date(2026, 8, 11, 12));
      const { container, rerender } = render(
        <StudyContributionGraph dailyData={[]} />,
      );
      const previousDay = container.querySelector(
        'rect[data-date="2026-09-10"]',
      )!;
      fireEvent.click(previousDay);
      expect(previousDay).toHaveFocus();
      vi.setSystemTime(new Date(2026, 8, 12, 12));
      rerender(<StudyContributionGraph dailyData={[]} />);
      expect(container.querySelectorAll('rect[tabindex="0"]')).toHaveLength(1);
      expect(previousDay).toHaveAttribute("tabindex", "0");
      expect(previousDay).toHaveFocus();
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps an open day's details current when study data changes", async () => {
    const today = getDateKeyDaysAgo(0);
    const { container, rerender } = render(
      <StudyContributionGraph dailyData={[{ date: today, total: 60 }]} />,
    );
    fireEvent.pointerMove(
      container.querySelector(`rect[data-date="${today}"]`)!,
    );
    expect(await screen.findByRole("tooltip")).toHaveTextContent("1m");
    rerender(
      <StudyContributionGraph dailyData={[{ date: today, total: 120 }]} />,
    );
    await waitFor(() =>
      expect(screen.getByRole("tooltip")).toHaveTextContent("2m"),
    );
  });

  it("updates localized day labels and the open tooltip without eagerly formatting every day", async () => {
    const runtime = await createI18nRuntime({ locale: "en-US" });
    const today = getDateKeyDaysAgo(0);
    const { container } = render(
      <I18nProvider runtime={runtime}>
        <StudyContributionGraph dailyData={[{ date: today, total: 120 }]} />
      </I18nProvider>,
    );
    const day = container.querySelector(`rect[data-date="${today}"]`)!;
    fireEvent.pointerMove(day);
    await screen.findByRole("tooltip");
    durationCalls.mockClear();
    await act(() => runtime.changeLocale("ar-SA"));
    const formatter = createLocaleFormatter("ar-SA");
    expect(day).toHaveAccessibleName(formatter.formatCalendarDate(today));
    expect(screen.getByRole("tooltip")).toHaveAttribute("dir", "rtl");
    expect(screen.getByRole("tooltip")).toHaveTextContent(
      runtime.t("learning:performance.heatmap.tooltip", {
        date: formatter.formatCalendarDate(today),
        duration: formatter.formatDuration(120, {
          maxUnits: 2,
          unitDisplay: "narrow",
        }),
      }),
    );
    expect(durationCalls.mock.calls.length).toBeLessThan(5);
  });

  it("keeps the tooltip hoverable and cleans up its portal and description on dismissal/unmount", async () => {
    const today = getDateKeyDaysAgo(0);
    const { container, unmount } = render(
      <StudyContributionGraph dailyData={[{ date: today, total: 60 }]} />,
    );
    const day = container.querySelector(`rect[data-date="${today}"]`)!;
    fireEvent.pointerMove(day);
    const tooltip = await screen.findByRole("tooltip");
    fireEvent.pointerLeave(day);
    fireEvent.pointerEnter(tooltip);
    await act(() => new Promise((resolve) => setTimeout(resolve, 150)));
    expect(tooltip).toBeInTheDocument();
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(day).not.toHaveAttribute("aria-describedby");
    fireEvent.pointerMove(day);
    await screen.findByRole("tooltip");
    unmount();
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    expect(day).not.toHaveAttribute("aria-describedby");
  });

  it("does not redraw the year when its parent republishes unchanged data", () => {
    const dailyData = [{ date: getDateKeyDaysAgo(0), total: 60 }];
    const { rerender } = render(
      <StudyContributionGraph dailyData={dailyData} />,
    );
    const renderCount = calendarRenders.mock.calls.length;
    rerender(<StudyContributionGraph dailyData={dailyData} />);
    expect(calendarRenders).toHaveBeenCalledTimes(renderCount);
  });

  it("hides the horizontal scrollbar while preserving horizontal overflow", () => {
    const { container } = render(
      <StudyContributionGraph
        dailyData={[{ date: "2026-06-07", total: 333 * 60 }]}
      />,
    );

    expect(container.querySelector(".overflow-x-auto")).toHaveClass(
      "no-scrollbar",
    );
  });

  it("keeps the latest day away from the right clipping edge", () => {
    const { container } = render(
      <StudyContributionGraph
        dailyData={[{ date: "2026-06-07", total: 333 * 60 }]}
      />,
    );

    const scrollContent = container.querySelector(".overflow-x-auto > div");

    expect(scrollContent).toHaveStyle({ paddingRight: "20px" });
  });

  it("keeps the adaptive thresholds behind a simple intensity legend", () => {
    render(
      <StudyContributionGraph
        dailyData={[
          { date: getDateKeyDaysAgo(2), total: 95 * 60 },
          { date: getDateKeyDaysAgo(1), total: 120 * 60 },
          { date: getDateKeyDaysAgo(0), total: 180 * 60 },
        ]}
      />,
    );

    expect(
      screen.queryByText(
        "Colors show how much you studied each day compared with your other study days.",
      ),
    ).not.toBeInTheDocument();
    expect(screen.getByText("Less")).toBeInTheDocument();
    expect(screen.getByText("More")).toBeInTheDocument();
    expect(screen.queryByText("1\u2013108 min")).not.toBeInTheDocument();
  });
});
