import React from "react";
import { act } from "react-test-renderer";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  renderWithAct,
  suppressReactTestRendererDeprecationWarning,
} from "../../test/render";

const mockApiGet = vi.hoisted(() => vi.fn(() => new Promise(() => {})));
const mockUsePerformanceStats = vi.hoisted(() => vi.fn());
const mockRefetch = vi.hoisted(() => vi.fn());
const mockAlert = vi.hoisted(() => vi.fn());
const mockWriteAsStringAsync = vi.hoisted(() => vi.fn(() => Promise.resolve()));
const mockSharingIsAvailableAsync = vi.hoisted(() =>
  vi.fn(() => Promise.resolve(true)),
);
const mockShareAsync = vi.hoisted(() => vi.fn(() => Promise.resolve()));

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  return {
    Alert: { alert: mockAlert },
    ActivityIndicator: createHostComponent("ActivityIndicator"),
    Dimensions: {
      get: () => ({ width: 390, height: 844 }),
    },
    Image: createHostComponent("Image"),
    ScrollView: createHostComponent("ScrollView"),
    StyleSheet: {
      create: (styles: any) => styles,
    },
    Text: createHostComponent("Text"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    View: createHostComponent("View"),
  };
});

vi.mock("react-native-safe-area-context", async () => {
  const React = await import("react");

  return {
    SafeAreaView: React.forwardRef<any, any>((props, ref) =>
      React.createElement("SafeAreaView", { ...props, ref }, props.children),
    ),
  };
});

vi.mock("react-native-svg", async () => {
  const React = await import("react");
  const createSvgComponent = (name: string) => (props: any) =>
    React.createElement(name, props, props.children);

  return {
    Circle: createSvgComponent("Circle"),
    Path: createSvgComponent("Path"),
    Svg: createSvgComponent("Svg"),
  };
});

vi.mock("lucide-react-native", async () => {
  const React = await import("react");
  const Icon = (props: any) => React.createElement("Icon", props);

  return {
    AlertTriangle: Icon,
    BarChart2: Icon,
    BookOpen: Icon,
    Brain: Icon,
    Clock: Icon,
    Download: Icon,
    FileText: Icon,
    Lightbulb: Icon,
    Radio: Icon,
    RefreshCw: Icon,
    Target: Icon,
  };
});

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@lumoralingo/api", () => ({
  apiGet: mockApiGet,
}));

vi.mock("expo-file-system/legacy", () => ({
  cacheDirectory: "file:///cache/",
  EncodingType: { UTF8: "utf8" },
  writeAsStringAsync: mockWriteAsStringAsync,
}));

vi.mock("expo-sharing", () => ({
  isAvailableAsync: mockSharingIsAvailableAsync,
  shareAsync: mockShareAsync,
}));

vi.mock("@lumoralingo/shared", () => ({
  formatDuration: (minutes: number) => `${minutes}m`,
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
  usePerformanceStats: mockUsePerformanceStats,
}));

vi.mock("../../../src/utils/analyticsTracker", () => ({
  trackScreenView: vi.fn(),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const restoreConsoleError = suppressReactTestRendererDeprecationWarning();

afterAll(() => {
  restoreConsoleError();
});

beforeEach(() => {
  mockApiGet.mockClear();
  mockAlert.mockClear();
  mockRefetch.mockClear();
  mockWriteAsStringAsync.mockClear();
  mockSharingIsAvailableAsync.mockClear();
  mockShareAsync.mockClear();
  mockUsePerformanceStats.mockReturnValue({
    stats: undefined,
    profile: null,
    isLoading: true,
    refetch: mockRefetch,
  });
});

(globalThis as any).React = React;

const readText = (node: any): string => {
  const children = node.props.children;
  if (Array.isArray(children)) return children.map(readTextValue).join("");
  return readTextValue(children);
};

const readTextValue = (value: any): string => {
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  if (value && typeof value === "object" && "props" in value) {
    return readText(value);
  }
  return "";
};

describe("StatsScreen", () => {
  it("keeps the loading state inside the tab safe-area shell", async () => {
    const { default: StatsScreen } = await import("../../../app/(tabs)/stats");
    const tree = renderWithAct(<StatsScreen />);

    expect(tree.toJSON()?.type).toBe("SafeAreaView");
    expect(tree.root.findByType("SafeAreaView").props.edges).toEqual([
      "top",
      "left",
      "right",
    ]);
  });

  it("renders day week month granularity controls in the loaded state", async () => {
    mockUsePerformanceStats.mockReturnValue({
      stats: {
        study_time: { total_minutes: 42 },
        reading_stats: { total_words: 1200, articles_count: 3 },
        memory_curve: { actual: [], ebbinghaus: [], total_words_analyzed: 0 },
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
    });

    const { default: StatsScreen } = await import("../../../app/(tabs)/stats");
    const tree = renderWithAct(<StatsScreen />);
    const text = tree.root.findAllByType("Text").map(readText);

    expect(text).toContain("Day");
    expect(text).toContain("Week");
    expect(text).toContain("Month");
    expect(text).not.toContain("7D");
    expect(text).not.toContain("30D");
    expect(text).not.toContain("90D");
  });

  it("matches the web KPI strip with four compact cards in one row", async () => {
    mockUsePerformanceStats.mockReturnValue({
      stats: {
        study_time: { total_minutes: 42 },
        reading_stats: {
          total_words: 1200,
          articles_count: 3,
          breakdown: { visual_reading_pages: 9, visual_reading_seconds: 360 },
        },
        memory_curve: { actual: [], ebbinghaus: [], total_words_analyzed: 0 },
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
    });

    const { default: StatsScreen } = await import("../../../app/(tabs)/stats");
    const tree = renderWithAct(<StatsScreen />);
    const text = tree.root.findAllByType("Text").map(readText);

    expect(text).toContain("Total Time");
    expect(text).toContain("Words Read");
    expect(text).toContain("Articles");
    expect(text).toContain("Clear Rate");
    expect(text).not.toContain("Visual Pages");

    const strip = tree.root.find(
      (node) => node.type === "View" && node.props.testID === "stats-kpi-strip",
    );
    expect(strip.props.className).toContain("flex-row");
    expect(strip.props.className).not.toContain("flex-wrap");

    const cards = tree.root.findAll(
      (node) => node.type === "View" && node.props.testID === "stats-kpi-card",
    );
    expect(cards).toHaveLength(4);
    cards.forEach((card) => {
      expect(card.props.className).toContain("flex-1");
      expect(card.props.className).not.toContain("w-[48%]");
    });
  });

  it("exports Learning Trends data as a Web-compatible CSV", async () => {
    mockApiGet
      .mockResolvedValueOnce({
        daily: [
          {
            date: "2026-05-20",
            label: "Today",
            total: 720,
            reading: 300,
            visual_reading: 120,
            sentence_study: 180,
            voice: 60,
            review: 60,
            podcast: 0,
          },
        ],
        podcast_channels: [],
      })
      .mockResolvedValueOnce({ daily: [], podcast_channels: [] });
    mockUsePerformanceStats.mockReturnValue({
      stats: {
        study_time: { total_minutes: 42 },
        reading_stats: { total_words: 1200, articles_count: 3 },
        memory_curve: { actual: [], ebbinghaus: [], total_words_analyzed: 0 },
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
    });

    const { default: StatsScreen } = await import("../../../app/(tabs)/stats");
    const tree = renderWithAct(<StatsScreen />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const exportButton = tree.root.find(
      (node) =>
        node.type === "TouchableOpacity" &&
        node.props.testID === "stats-learning-trends-export",
    );

    await act(async () => {
      await exportButton.props.onPress();
    });

    expect(mockWriteAsStringAsync).toHaveBeenCalledTimes(1);
    const [fileUri, csv, options] = mockWriteAsStringAsync.mock
      .calls[0] as unknown as [string, string, { encoding: string }];
    expect(fileUri).toMatch(
      /^file:\/\/\/cache\/learning-trends-day-\d{4}-\d{2}-\d{2}\.csv$/,
    );
    expect(csv).toBe(
      [
        "Period,Total (min),Reading (min),Visual Reading (min),Sentence (min),Voice (min),Review (min),Podcast (min)",
        "Today,12,5,2,3,1,1,0",
      ].join("\n"),
    );
    expect(options).toEqual({ encoding: "utf8" });
    expect(mockShareAsync).toHaveBeenCalledWith(fileUri, {
      mimeType: "text/csv",
      dialogTitle: "Export Learning Trends",
    });
  });
});
