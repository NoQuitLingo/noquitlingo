import React from "react";
import { Dimensions, StyleSheet } from "react-native";
import {
  act,
  fireEvent,
  render as renderNative,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { apiGet, publishApiMutation } from "@lumoralingo/api";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  bindClientCacheMutations,
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";

const mockUsePerformanceStats = jest.fn();
const mockRefetch = jest.fn();
const mockRouterPush = jest.fn();
const mockFocusEffects: Array<() => void | (() => void)> = [];
let mockStatsCache: ClientReadCache;
let mockStatsStorage: ReturnType<typeof createMemoryCacheStorage>;
const mockWriteAsStringAsync = jest.fn(
  (_fileUri: string, _contents: string, _options: { encoding: string }) =>
    Promise.resolve(),
);
const mockSharingIsAvailableAsync = jest.fn(() => Promise.resolve(true));
const mockShareAsync = jest.fn(
  (_fileUri: string, _options: { dialogTitle: string; mimeType: string }) =>
    Promise.resolve(),
);
const mockShowNativeNotice = jest.fn();
const mockShowRefreshNotice = jest.fn();

jest.spyOn(Dimensions, "get").mockReturnValue({
  width: 390,
  height: 844,
  scale: 3,
  fontScale: 1,
});

jest.mock("react-native-safe-area-context", () => ({
  SafeAreaView: "SafeAreaView",
}));

jest.mock("react-native-svg", () => ({
  Circle: "Circle",
  Path: "Path",
  Svg: "Svg",
}));

jest.mock("lucide-react-native", () => ({
  AlertTriangle: () => null,
  BarChart2: () => null,
  BookOpen: () => null,
  Brain: () => null,
  Clock: () => null,
  Download: () => null,
  FileText: () => null,
  Lightbulb: () => null,
  Radio: () => null,
  RefreshCw: () => null,
  Target: () => null,
}));

jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockRouterPush }),
  useFocusEffect: (effect: () => void | (() => void)) => {
    mockFocusEffects.push(effect);
  },
}));

jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  apiGet: jest.fn(() => new Promise(() => undefined)),
  authFetch: async (path: string, options: RequestInit) =>
    Response.json(
      await jest.requireMock("@lumoralingo/api").apiGet(path, options),
    ),
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockStatsCache,
}));

jest.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { UTF8: "utf8" },
  writeAsStringAsync: (...args: [string, string, { encoding: string }]) =>
    mockWriteAsStringAsync(...args),
}));

jest.mock("expo-sharing", () => ({
  isAvailableAsync: () => mockSharingIsAvailableAsync(),
  shareAsync: (...args: [string, { dialogTitle: string; mimeType: string }]) =>
    mockShareAsync(...args),
}));

jest.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: (...args: unknown[]) => mockShowNativeNotice(...args),
  showRefreshNotice: (...args: unknown[]) => mockShowRefreshNotice(...args),
}));

jest.mock("@lumoralingo/shared", () => ({
  ...jest.requireActual("@lumoralingo/shared"),
  formatDuration: (minutes: number) => `${minutes}m`,
  formatSeconds: (seconds: number) => `${Math.round(seconds / 60)}m`,
  formatWordCount: (count: number) => String(count),
  getPerformanceWindowDays: (granularity: "day" | "week" | "month") =>
    granularity === "day" ? 30 : granularity === "week" ? 84 : 365,
  getPerformanceWindowLabel: (granularity: "day" | "week" | "month") =>
    granularity === "day"
      ? "30 days"
      : granularity === "week"
        ? "12 weeks"
        : "12 months",
  PERFORMANCE_GRANULARITY_OPTIONS: [
    { value: "day", label: "Day", windowDays: 30, windowLabel: "30 days" },
    { value: "week", label: "Week", windowDays: 84, windowLabel: "12 weeks" },
    {
      value: "month",
      label: "Month",
      windowDays: 365,
      windowLabel: "12 months",
    },
  ],
  usePerformanceStats: (...args: unknown[]) => mockUsePerformanceStats(...args),
}));

jest.mock("../../../src/utils/analyticsTracker", () => ({
  trackScreenView: jest.fn(),
}));

import StatsScreen from "../../../app/(tabs)/stats";

const queryClients: QueryClient[] = [];
function render(element: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  queryClients.push(client);
  return renderNative(element, {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
}

afterEach(() => {
  for (const client of queryClients.splice(0)) client.clear();
  mockStatsCache.dispose();
});

beforeEach(() => {
  mockStatsStorage = createMemoryCacheStorage();
  // Keep the cache and Query runtime on the same controlled clock. Capturing
  // the real Date.now before the test installs its spy makes the initial writes
  // newer under parallel load, so a +61s advance may still be inside the 60s TTL.
  mockStatsCache = new ClientReadCache(mockStatsStorage, {
    now: () => Date.now(),
  });
  mockStatsCache.setScope("account-a");
  (globalThis as { __DEV__?: boolean }).__DEV__ = true;
  jest.clearAllMocks();
  jest
    .mocked(apiGet)
    .mockReset()
    .mockImplementation(() => new Promise(() => undefined));
  mockFocusEffects.length = 0;
  mockUsePerformanceStats.mockReturnValue({
    stats: undefined,
    profile: null,
    isLoading: true,
    refetch: mockRefetch,
  });
});

const loadedStats = {
  stats: {
    study_time: { total_minutes: 42 },
    reading_stats: { total_words: 1200, articles_count: 3 },
  },
  profile: {
    clear_rate: 0.8,
    unclear_count: 0,
    vocab_gap_count: 0,
    grammar_gap_count: 0,
    meaning_gap_count: 0,
    collocation_gap_count: 0,
  },
  isLoading: false,
  refetch: mockRefetch,
};

describe("StatsScreen", () => {
  it("restores the actual shared stats model and RN screen before all held requests after rebuilding storage and Query runtime", async () => {
    mockUsePerformanceStats.mockImplementation(
      jest.requireActual("@lumoralingo/shared").usePerformanceStats,
    );
    const totals = {
      study_time: { total_minutes: 90 },
      reading_stats: { total_words: 1250, articles_count: 3 },
    };
    const profile = {
      total_sentences_studied: 10,
      clear_count: 8,
      unclear_count: 2,
      clear_rate: 0.8,
      vocab_gap_count: 2,
      grammar_gap_count: 0,
      meaning_gap_count: 0,
      collocation_gap_count: 0,
    };
    const detail = {
      daily: [
        {
          date: "2026-09-08",
          label: "Saved period",
          total: 600,
          reading: 300,
          sentence_study: 200,
          voice: 100,
        },
      ],
      podcast_channels: [],
    };
    const value = (path: string) =>
      path.includes("study-time")
        ? detail
        : path.includes("profile")
          ? profile
          : totals;
    jest
      .mocked(apiGet)
      .mockImplementation(async (path) => value(String(path)) as never);
    const now = Date.now();
    const clock = jest.spyOn(Date, "now").mockReturnValue(now);
    const persisted = jest.spyOn(mockStatsStorage, "commit");
    let view: ReturnType<typeof render> | undefined;
    try {
      view = render(<StatsScreen />);
      await screen.findByText("1h 30m");
      await screen.findByText("Saved period");
      await screen.findByText("80%");
      await waitFor(async () =>
        expect((await mockStatsStorage.usage("account-a")).entries).toBe(4),
      );
      expect(persisted.mock.calls.map(([entry]) => entry.validatedAt)).toEqual([
        now,
        now,
        now,
        now,
      ]);
      view.unmount();
      mockStatsCache.dispose();
      mockStatsCache = new ClientReadCache(mockStatsStorage, {
        now: () => Date.now(),
      });
      mockStatsCache.setScope("account-a");
      clock.mockReturnValue(now + 61_000);
      const held: Array<{ path: string; resolve: (value: unknown) => void }> =
        [];
      jest
        .mocked(apiGet)
        .mockClear()
        .mockImplementation(
          (path) =>
            new Promise((resolve) => {
              held.push({ path: String(path), resolve });
            }) as never,
        );
      view = render(<StatsScreen />);
      await waitFor(() => expect(held).toHaveLength(4));
      expect(screen.getByText("1h 30m")).toBeTruthy();
      expect(screen.getByText("Saved period")).toBeTruthy();
      expect(screen.getByText("80%")).toBeTruthy();
      expect(screen.queryByTestId("stats-loading-skeleton")).toBeNull();
      await act(async () => {
        held
          .find((item) => item.path.startsWith("/api/performance?"))!
          .resolve({ ...totals, study_time: { total_minutes: 120 } });
      });
      await screen.findByText("2h");
      expect(screen.getByText("80%")).toBeTruthy();
      await act(async () => {
        held
          .filter((item) => !item.path.startsWith("/api/performance?"))
          .forEach((item) => item.resolve(value(item.path)));
      });
      jest
        .mocked(apiGet)
        .mockRejectedValue(new Error("private backend diagnostic"));
      fireEvent.press(screen.getByLabelText("Refresh learning insights"));
      await waitFor(() =>
        expect(mockShowRefreshNotice).toHaveBeenCalledWith(
          expect.objectContaining({ id: "common:refreshFailures.statistics" }),
        ),
      );
      expect(
        screen.queryByText("Your previous insights are still shown."),
      ).toBeNull();
      expect(screen.getByText("2h")).toBeTruthy();
      expect(screen.getByText("Saved period")).toBeTruthy();
      expect(screen.queryByText("private backend diagnostic")).toBeNull();
    } finally {
      view?.unmount();
      persisted.mockRestore();
      clock.mockRestore();
    }
  });

  it("renders section-by-section skeletons inside the tab safe-area shell", () => {
    const view = render(<StatsScreen />);

    const rootJson = view.toJSON();
    expect(Array.isArray(rootJson) ? rootJson[0]?.type : rootJson?.type).toBe(
      "SafeAreaView",
    );
    expect(view.UNSAFE_getByType("SafeAreaView" as any).props.edges).toEqual([
      "top",
      "left",
      "right",
    ]);
    expect(screen.getByTestId("stats-loading-skeleton")).toBeTruthy();
    expect(screen.getByTestId("stats-controls-skeleton")).toBeTruthy();
    expect(screen.getAllByTestId("stats-kpi-skeleton-card")).toHaveLength(4);
    expect(screen.getByTestId("stats-trends-skeleton")).toBeTruthy();
    expect(screen.getByTestId("stats-activity-skeleton")).toBeTruthy();
    expect(screen.getByTestId("stats-podcast-skeleton")).toBeTruthy();
    expect(
      screen.getAllByTestId("stats-skeleton-shimmer", {
        includeHiddenElements: true,
      }),
    ).toHaveLength(7);
    expect(screen.queryByText("ANALYZING METRICS...")).toBeNull();
  });

  it("renders day week month granularity controls in the loaded state", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    render(<StatsScreen />);

    expect(screen.getByText("Day")).toBeTruthy();
    expect(screen.getByText("Week")).toBeTruthy();
    expect(screen.getByText("Month")).toBeTruthy();
    expect(screen.queryByText("7D")).toBeNull();
    expect(screen.queryByText("30D")).toBeNull();
    expect(screen.queryByText("90D")).toBeNull();
  });

  it("preserves annual selection while masking totals for a new range", async () => {
    jest
      .mocked(apiGet)
      .mockResolvedValue({ daily: [], podcast_channels: [] } as never);
    mockUsePerformanceStats.mockImplementation((_days, granularity) =>
      granularity === "week"
        ? { ...loadedStats, stats: undefined, isLoading: true }
        : loadedStats,
    );
    const view = render(<StatsScreen />);
    await waitFor(() =>
      expect(
        screen
          .queryAllByRole("button")
          .some((button) =>
            button.props.accessibilityLabel?.includes("minutes studied"),
          ),
      ).toBe(true),
    );
    const day = screen
      .getAllByRole("button")
      .find((button) =>
        button.props.accessibilityLabel?.includes("minutes studied"),
      )!;
    const label = day.props.accessibilityLabel;
    fireEvent.press(day);
    expect(screen.getByLabelText(label).props.accessibilityState.selected).toBe(
      true,
    );

    fireEvent.press(screen.getByText("Week"));
    expect(screen.queryByTestId("stats-loading-skeleton")).toBeNull();
    expect(screen.getByTestId("stats-kpi-loading")).toBeTruthy();
    expect(screen.queryByTestId("stats-kpi-strip")).toBeNull();
    expect(screen.queryByText("42m")).toBeNull();
    expect(screen.getByLabelText(label).props.accessibilityState.selected).toBe(
      true,
    );
    expect(screen.getByText("Month")).toBeTruthy();

    mockUsePerformanceStats.mockReturnValue({
      ...loadedStats,
      stats: { ...loadedStats.stats, study_time: { total_minutes: 60 } },
    });
    view.rerender(<StatsScreen />);
    expect(screen.queryByTestId("stats-kpi-loading")).toBeNull();
    expect(screen.getByText("1h")).toBeTruthy();
    expect(screen.getByLabelText(label).props.accessibilityState.selected).toBe(
      true,
    );
  });

  it("keeps newly loaded Month widgets visible when a statistics refresh follows", async () => {
    mockUsePerformanceStats.mockImplementation(
      jest.requireActual("@lumoralingo/shared").usePerformanceStats,
    );
    const totalsFor = (minutes: number) => ({
      study_time: { total_minutes: minutes },
      reading_stats: { total_words: minutes * 10, articles_count: 2 },
    });
    const detailFor = (label: string) => ({
      daily: [
        {
          date: "2026-05-20",
          label,
          total: 900,
          reading: 300,
          sentence_study: 180,
          voice: 60,
        },
      ],
      podcast_channels: [],
    });
    jest.mocked(apiGet).mockImplementation(async (path) => {
      const url = String(path);
      if (url === "/api/sentence-study/profile") return loadedStats.profile;
      if (url.startsWith("/api/performance?")) {
        return totalsFor(url.includes("granularity=month") ? 120 : 30) as never;
      }
      if (url.includes("days=365&granularity=day")) {
        return detailFor("Annual period") as never;
      }
      return detailFor(
        url.includes("granularity=month") ? "Month period" : "Day period",
      ) as never;
    });
    const stopMutations = bindClientCacheMutations(mockStatsCache);
    try {
      render(<StatsScreen />);
      await screen.findByText("Day period");

      fireEvent.press(screen.getByText("Month"));
      await screen.findByText("Month period");
      await screen.findByText("2h");

      const heldRefreshes: Array<(value: unknown) => void> = [];
      jest.mocked(apiGet).mockImplementation(
        () =>
          new Promise((resolve) => {
            heldRefreshes.push(resolve);
          }) as never,
      );
      await act(async () => {
        publishApiMutation("account-a", "POST", "/api/analytics/events/batch");
        await Promise.resolve();
      });
      await waitFor(() => expect(heldRefreshes).toHaveLength(4));

      expect(screen.getByText("Month period")).toBeTruthy();
      expect(screen.getByText("2h")).toBeTruthy();
      expect(screen.queryByTestId("stats-kpi-loading")).toBeNull();
      expect(screen.queryByTestId("stats-learning-trends-loading")).toBeNull();
    } finally {
      stopMutations();
    }
  });

  it("keeps the shell usable after a totals failure without showing false zeroes or raw errors", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    const view = render(<StatsScreen />);
    mockUsePerformanceStats.mockReturnValue({
      ...loadedStats,
      stats: undefined,
      error: "private backend error",
    });
    view.rerender(<StatsScreen />);
    expect(screen.queryByTestId("stats-loading-skeleton")).toBeNull();
    expect(screen.queryByTestId("stats-kpi-loading")).toBeNull();
    expect(screen.queryByText("private backend error")).toBeNull();
    expect(screen.getByText("Learning insights unavailable")).toBeTruthy();
    expect(screen.getAllByText("—")).toHaveLength(3);
    fireEvent.press(screen.getByRole("button", { name: "Try again" }));
    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it("selects the latest trend bar after switching from Week back to cached Day data", async () => {
    const buildDailyData = (count: number, labelPrefix: string) =>
      Array.from({ length: count }, (_, index) => ({
        date: `2026-05-${String(index + 1).padStart(2, "0")}`,
        label: `${labelPrefix} ${index + 1}`,
        total: 900,
        reading: 300,
        sentence_study: 180,
        voice: 60,
      }));
    const dayData = buildDailyData(30, "Day");
    const weekData = buildDailyData(12, "Week");
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    jest.mocked(apiGet).mockResolvedValue({
      daily: dayData,
      podcast_channels: [],
    } as never);

    render(<StatsScreen />);
    await waitFor(() => expect(screen.getByText("Day 30")).toBeTruthy());

    jest.mocked(apiGet).mockResolvedValue({
      daily: weekData,
      podcast_channels: [],
    } as never);
    fireEvent.press(screen.getByText("Week"));
    await waitFor(() => expect(screen.getByText("Week 12")).toBeTruthy());
    fireEvent.press(screen.getByLabelText("View study details for Week 12"));

    jest.mocked(apiGet).mockResolvedValue({
      daily: dayData,
      podcast_channels: [],
    } as never);
    fireEvent.press(screen.getByText("Day"));

    await waitFor(() => expect(screen.getByText("Day 30")).toBeTruthy());
    expect(screen.queryByText("Day 12")).toBeNull();
  });

  it("keeps Learning Trends space reserved while study details load", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    const view = render(<StatsScreen />);

    expect(screen.getByText("Learning Trends")).toBeTruthy();
    expect(screen.queryByText("Export")).toBeNull();
    expect(screen.queryByText("Exporting")).toBeNull();
    const loadingBody = view.UNSAFE_getByProps({
      testID: "stats-learning-trends-loading",
    });
    expect(loadingBody).toBeTruthy();
    const loadingStyle = StyleSheet.flatten(loadingBody.props.style) ?? {};
    const reservedHeight = Math.max(
      Number(loadingStyle.height ?? 0),
      Number(loadingStyle.minHeight ?? 0),
    );
    expect(reservedHeight).toBeGreaterThanOrEqual(180);
    expect(screen.queryByText(">> NO_DATA_AVAILABLE")).toBeNull();
  });

  it("reuses the loaded Learning Trends height while the next range loads", async () => {
    const detail = {
      daily: [
        {
          date: "2026-05-20",
          label: "Day 1",
          total: 900,
          reading: 300,
          sentence_study: 180,
          voice: 60,
        },
      ],
      podcast_channels: [],
    };
    jest.mocked(apiGet).mockResolvedValue(detail as never);
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    const view = render(<StatsScreen />);
    await waitFor(() => expect(screen.getByText("Day 1")).toBeTruthy());
    fireEvent(view.getByTestId("stats-learning-trends-content"), "layout", {
      nativeEvent: {
        layout: { height: 332, width: 326, x: 0, y: 0 },
      },
    });

    const pendingResolvers: Array<(value: unknown) => void> = [];
    jest.mocked(apiGet).mockImplementation(
      () =>
        new Promise((resolve) => {
          pendingResolvers.push(resolve);
        }) as never,
    );
    fireEvent.press(screen.getByText("Week"));
    await waitFor(() => expect(pendingResolvers).toHaveLength(1));

    const loadingBody = view.getByTestId("stats-learning-trends-loading");
    expect(StyleSheet.flatten(loadingBody.props.style)).toMatchObject({
      minHeight: 332,
    });
  });

  it("selects the latest trend before committing loaded range data", async () => {
    const buildDetail = (label: string) => ({
      daily: [
        {
          date: "2026-05-20",
          label,
          total: 900,
          reading: 300,
          sentence_study: 180,
          voice: 60,
        },
      ],
      podcast_channels: [],
    });
    jest.mocked(apiGet).mockResolvedValue(buildDetail("Day 1") as never);
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    const commits: Array<{
      hasWeekData: boolean;
      hasSelectedWeek: boolean;
    }> = [];
    let view: ReturnType<typeof render> | undefined;
    view = render(
      <React.Profiler
        id="stats-range-switch"
        onRender={() => {
          if (!view) return;
          commits.push({
            hasWeekData: Boolean(
              view.queryByLabelText("View study details for Week 1"),
            ),
            hasSelectedWeek: view.queryAllByText("Week 1").length > 0,
          });
        }}
      >
        <StatsScreen />
      </React.Profiler>,
    );
    await waitFor(() => expect(screen.getByText("Day 1")).toBeTruthy());

    const pendingResolvers: Array<(value: unknown) => void> = [];
    jest.mocked(apiGet).mockImplementation(
      () =>
        new Promise((resolve) => {
          pendingResolvers.push(resolve);
        }) as never,
    );
    fireEvent.press(screen.getByText("Week"));
    await waitFor(() => expect(pendingResolvers).toHaveLength(1));
    expect(view.queryByTestId("stats-learning-trends-loading")).toBeTruthy();

    commits.length = 0;
    await act(async () => {
      pendingResolvers.forEach((resolve) => resolve(buildDetail("Week 1")));
      await Promise.resolve();
    });
    await waitFor(() => expect(screen.getByText("Week 1")).toBeTruthy());

    expect(commits.some((commit) => commit.hasWeekData)).toBe(true);
    expect(commits).toEqual(
      expect.not.arrayContaining([
        { hasWeekData: true, hasSelectedWeek: false },
      ]),
    );
  });

  it("does not render the top analytics heading", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    render(<StatsScreen />);

    expect(screen.queryByText("Analytics")).toBeNull();
    expect(screen.queryByText("Performance")).toBeNull();
  });

  it("keeps KPI cards readable in a wrapped two-column strip", () => {
    mockUsePerformanceStats.mockReturnValue({
      ...loadedStats,
      stats: {
        ...loadedStats.stats,
        reading_stats: {
          total_words: 1200,
          articles_count: 3,
          breakdown: { visual_reading_pages: 9, visual_reading_seconds: 360 },
        },
      },
    });

    const view = render(<StatsScreen />);

    expect(screen.getByText("Total Time")).toBeTruthy();
    expect(screen.getByText("Words Read")).toBeTruthy();
    expect(screen.getByText("Articles")).toBeTruthy();
    expect(screen.getByText("Clear Rate")).toBeTruthy();
    expect(screen.queryByText("Visual Pages")).toBeNull();

    const strip = view.UNSAFE_getByProps({ testID: "stats-kpi-strip" });
    expect(strip.props.className).toContain("flex-row");
    expect(strip.props.className).toContain("flex-wrap");

    const cards = view
      .UNSAFE_getAllByProps({ testID: "stats-kpi-card" })
      .filter((card) => card.children.length > 1);
    expect(cards).toHaveLength(4);
    cards.forEach((card) => {
      expect(card.props.className).toContain("flex-row");
      expect(card.props.className).toContain("items-center");
      const style = Array.isArray(card.props.style)
        ? Object.assign({}, ...card.props.style)
        : card.props.style;
      expect(style.flexBasis).toBe("48%");
    });
  });

  it("does not apply shadows to stats cards", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    const view = render(<StatsScreen />);

    const cards = view
      .UNSAFE_getAllByProps({ testID: "stats-kpi-card" })
      .filter((card) => card.children.length > 1);
    cards.forEach((card) => {
      const style = Array.isArray(card.props.style)
        ? Object.assign({}, ...card.props.style)
        : card.props.style;
      expect(style).not.toHaveProperty("shadowColor");
      expect(style).not.toHaveProperty("shadowOffset");
      expect(style).not.toHaveProperty("shadowOpacity");
      expect(style).not.toHaveProperty("shadowRadius");
      expect(style).not.toHaveProperty("elevation");
    });
  });

  it("does not render the Problem Distribution panel", () => {
    mockUsePerformanceStats.mockReturnValue({
      ...loadedStats,
      profile: {
        ...loadedStats.profile,
        unclear_count: 4,
        vocab_gap_count: 1,
        grammar_gap_count: 1,
        meaning_gap_count: 1,
        collocation_gap_count: 1,
      },
    });

    render(<StatsScreen />);

    expect(screen.queryByText("Problem Distribution")).toBeNull();
  });

  it("does not render the Insights panel", () => {
    mockUsePerformanceStats.mockReturnValue({
      ...loadedStats,
      profile: {
        ...loadedStats.profile,
        insights: ["Review long sentences more often"],
      },
    });

    render(<StatsScreen />);

    expect(screen.queryByText("Insights")).toBeNull();
  });

  it("does not render the Memory Curve card", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    render(<StatsScreen />);

    expect(screen.queryByText("Memory Curve")).toBeNull();
  });

  it("exports Learning Trends data as a Web-compatible CSV", async () => {
    jest.mocked(apiGet).mockResolvedValue({
      daily: [
        {
          date: "2026-05-20",
          label: "Today",
          total: 1080,
          reading: 300,
          visual_reading: 120,
          youtube: 180,
          sentence_study: 180,
          voice: 60,
          sentence_review: 20,
          article_review: 40,
          review: 60,
          podcast: 180,
          podcast_normal: 60,
          podcast_intensive: 120,
        },
      ],
      podcast_channels: [],
    } as never);
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    render(<StatsScreen />);
    await screen.findByText("Today");
    expect(apiGet).toHaveBeenCalledTimes(2);
    fireEvent.press(screen.getByLabelText("Export Learning Trends"));

    await waitFor(() =>
      expect(mockWriteAsStringAsync).toHaveBeenCalledTimes(1),
    );
    const [fileUri, csv, options] = mockWriteAsStringAsync.mock.calls[0] as [
      string,
      string,
      { encoding: string },
    ];
    expect(fileUri).toMatch(
      /^file:\/\/\/cache\/learning-trends-day-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    expect(csv).toBe(
      [
        "Period,Total (min),Reading (min),Visual Reading (min),YouTube (min),Sentence (min),Voice (min),Review (min),Podcast Normal (min),Podcast Intensive (min)",
        "Today,18,5,2,3,3,1,1,1,2",
      ].join("\n"),
    );
    expect(options).toEqual({ encoding: "utf8" });
    expect(mockShareAsync).toHaveBeenCalledWith(fileUri, {
      mimeType: "text/csv",
      dialogTitle: "Export Learning Trends",
    });
    expect(mockShowNativeNotice).toHaveBeenCalledWith({
      title: { id: "learning:performance.export.readyTitle" },
      message: { id: "learning:performance.export.readyMessage" },
      tone: "success",
    });
    expect(mockShowNativeNotice.mock.calls.flat()).not.toContain(fileUri);
  });

  it("offers distinct Voice Practice and Voice Lab development shortcuts", () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    render(<StatsScreen />);

    fireEvent.press(screen.getByLabelText("Open Voice Practice"));
    expect(mockRouterPush).toHaveBeenCalledWith("/voice");

    fireEvent.press(screen.getByLabelText("Open Voice Lab"));
    expect(mockRouterPush).toHaveBeenCalledWith("/voice-lab");
  });

  it("hides development diagnostics outside development builds", () => {
    (globalThis as { __DEV__?: boolean }).__DEV__ = false;
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    render(<StatsScreen />);

    expect(screen.queryByText("Algo")).toBeNull();
    expect(screen.queryByText("Curve")).toBeNull();
    expect(screen.queryByText("Events")).toBeNull();
    expect(screen.queryByText("Voice Practice")).toBeNull();
    expect(screen.queryByText("Voice Lab")).toBeNull();
  });

  it("fetches only the new range and keeps focus subscription stable", async () => {
    jest
      .mocked(apiGet)
      .mockResolvedValue({ daily: [], podcast_channels: [] } as never);
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    const focusEffect = mockFocusEffects.at(-1)!;
    focusEffect();
    fireEvent.press(screen.getByText("Week"));
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(3));
    expect(mockFocusEffects.at(-1)).toBe(focusEffect);
    expect(mockRefetch).not.toHaveBeenCalled();
    expect(
      jest
        .mocked(apiGet)
        .mock.calls.filter(([url]) =>
          String(url).includes("days=365&granularity=day"),
        ),
    ).toHaveLength(1);
    fireEvent.press(screen.getByText("Month"));
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(4));
    expect(mockFocusEffects.at(-1)).toBe(focusEffect);
    expect(jest.mocked(apiGet).mock.calls.at(-1)?.[0]).toContain(
      "days=365&granularity=month",
    );
  });

  it("does not replace the active range with a late response", async () => {
    const buildDetail = (label: string) => ({
      daily: [
        {
          date: "2026-05-20",
          label,
          total: 60,
          reading: 60,
          sentence_study: 0,
          voice: 0,
        },
      ],
      podcast_channels: [],
    });
    jest.mocked(apiGet).mockResolvedValue(buildDetail("Day result") as never);
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    await screen.findByText("Day result");
    let resolveWeek!: (value: unknown) => void;
    let weekSignal: AbortSignal | null | undefined;
    jest.mocked(apiGet).mockImplementation((url, options) => {
      if (String(url).includes("granularity=week")) {
        weekSignal = options?.signal;
        return new Promise((resolve) => {
          resolveWeek = resolve;
        }) as never;
      }
      return Promise.resolve(buildDetail("Month result")) as never;
    });
    fireEvent.press(screen.getByText("Week"));
    await waitFor(() => expect(resolveWeek).toBeDefined());
    fireEvent.press(screen.getByText("Month"));
    await screen.findByText("Month result");
    expect(weekSignal?.aborted).toBe(true);
    await act(async () => resolveWeek(buildDetail("Stale week result")));
    expect(screen.getByText("Month result")).toBeTruthy();
    expect(screen.queryByText("Stale week result")).toBeNull();
  });

  it("reuses pending detail requests when refresh is pressed repeatedly", async () => {
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    fireEvent.press(screen.getByLabelText("Refresh learning insights"));
    fireEvent.press(screen.getByLabelText("Refresh learning insights"));
    expect(apiGet).toHaveBeenCalledTimes(2);
  });

  it("retries failed details without displaying backend text", async () => {
    jest.mocked(apiGet).mockRejectedValue(new Error("private provider detail"));
    mockUsePerformanceStats.mockReturnValue(loadedStats);
    render(<StatsScreen />);
    const retry = await screen.findByRole("button", { name: "Try again" });
    // The shared banner can appear after only one of the two initial reads fails.
    // This case retries both failed details, not an unrelated still-pending read.
    await waitFor(() => expect(queryClients.at(-1)!.isFetching()).toBe(0));
    expect(apiGet).toHaveBeenCalledTimes(2);
    expect(screen.queryByText("private provider detail")).toBeNull();
    jest
      .mocked(apiGet)
      .mockResolvedValue({ daily: [], podcast_channels: [] } as never);
    fireEvent.press(retry);
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull(),
    );
    expect(apiGet).toHaveBeenCalledTimes(4);
  });

  it("refreshes stats and study details when returning to the Stats tab", async () => {
    jest
      .mocked(apiGet)
      .mockResolvedValue({ daily: [], podcast_channels: [] } as never);
    mockUsePerformanceStats.mockReturnValue(loadedStats);

    render(<StatsScreen />);
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
    expect(mockFocusEffects.length).toBeGreaterThan(0);
    const focusEffect = mockFocusEffects[mockFocusEffects.length - 1];

    focusEffect();
    expect(mockRefetch).not.toHaveBeenCalled();

    focusEffect();

    await waitFor(() => expect(mockRefetch).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(4));
  });
});
