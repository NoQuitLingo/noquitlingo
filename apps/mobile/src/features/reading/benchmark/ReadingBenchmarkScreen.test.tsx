import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";

const benchmarkScreenMocks = vi.hoisted(() => ({
  nativeRendererRenderCount: vi.fn(),
  jumpToSentence: vi.fn(),
}));

vi.mock("expo-router", () => ({
  useRouter: () => ({ back: vi.fn() }),
}));

vi.mock("../native/NativeReadingRenderer", async () => {
  const React = await import("react");
  const { Text, TouchableOpacity, View } = await import("react-native");

  return {
    NativeReadingRenderer: React.forwardRef((_props: any, ref: any) => {
      const [scrollRenderCount, setScrollRenderCount] = React.useState(0);
      React.useImperativeHandle(ref, () => ({
        jumpToSentence: benchmarkScreenMocks.jumpToSentence,
      }));
      benchmarkScreenMocks.nativeRendererRenderCount();
      return (
        <View testID="mock-reading-renderer">
          <Text>scroll renders: {scrollRenderCount}</Text>
          <TouchableOpacity
            onPress={() => setScrollRenderCount((count) => count + 1)}
          >
            <Text>Mock Scroll Render</Text>
          </TouchableOpacity>
        </View>
      );
    }),
  };
});

import ReadingBenchmarkScreen from "./ReadingBenchmarkScreen";

describe("ReadingBenchmarkScreen profiling", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not count the displayed stats refresh as another renderer profile sample", () => {
    vi.useFakeTimers();
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);

    act(() => {
      vi.advanceTimersByTime(160);
    });
    const profileLogsAfterFirstStatsRefresh = consoleInfo.mock.calls.filter(
      ([label]) => label === "[ReadingBenchmark] profile",
    ).length;

    act(() => {
      vi.advanceTimersByTime(160);
    });
    const profileLogsAfterSecondStatsRefresh = consoleInfo.mock.calls.filter(
      ([label]) => label === "[ReadingBenchmark] profile",
    ).length;

    expect(profileLogsAfterFirstStatsRefresh).toBe(1);
    expect(profileLogsAfterSecondStatsRefresh).toBe(1);
    expect(benchmarkScreenMocks.nativeRendererRenderCount).toHaveBeenCalledTimes(
      1,
    );
  });

  it("freezes the initial profile before scroll-driven renderer updates", () => {
    vi.useFakeTimers();
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);

    act(() => {
      vi.advanceTimersByTime(160);
    });
    const profileLogsBeforeInitialLock = consoleInfo.mock.calls.filter(
      ([label]) => label === "[ReadingBenchmark] profile",
    ).length;

    act(() => {
      vi.advanceTimersByTime(1600);
    });
    fireEvent.press(screen.getByText("Mock Scroll Render"));
    act(() => {
      vi.advanceTimersByTime(160);
    });
    const profileLogsAfterScrollRender = consoleInfo.mock.calls.filter(
      ([label]) => label === "[ReadingBenchmark] profile",
    ).length;

    expect(profileLogsBeforeInitialLock).toBe(1);
    expect(profileLogsAfterScrollRender).toBe(1);
    expect(benchmarkScreenMocks.nativeRendererRenderCount).toHaveBeenCalledTimes(
      2,
    );
  });

  it("can switch the benchmark to a long repeated corpus", () => {
    vi.useFakeTimers();
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);
    fireEvent.press(screen.getByText("Long x4"));

    const dataLogs = consoleInfo.mock.calls.filter(
      ([label]) => label === "[ReadingBenchmark] data",
    );
    const latestReport = JSON.parse(dataLogs[dataLogs.length - 1]?.[1] as string);

    expect(latestReport).toMatchObject({
      corpusVariant: "repeat-4x",
      repeatCount: 4,
      articleSentences: 912,
    });
    expect(screen.getByText("Baseline")).toBeTruthy();
  });

  it("runs deterministic replay checkpoints from the benchmark controls", () => {
    vi.useFakeTimers();
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);
    fireEvent.press(screen.getByText("Replay Probe"));

    expect(benchmarkScreenMocks.jumpToSentence).toHaveBeenCalledWith(0, {
      animated: false,
      align: "center",
    });

    act(() => {
      vi.advanceTimersByTime(10000);
    });

    expect(
      consoleInfo.mock.calls.some(
        ([label]) => label === "[ReadingBenchmark] replay-step",
      ),
    ).toBe(true);
    expect(
      consoleInfo.mock.calls.some(
        ([label]) => label === "[ReadingBenchmark] replay-summary",
      ),
    ).toBe(true);
  });
});
