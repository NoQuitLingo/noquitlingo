import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";

const benchmarkScreenMocks = vi.hoisted(() => ({
  nativeRendererRenderCount: vi.fn(),
  pinnedRendererRenderCount: vi.fn(),
  jumpToSentence: vi.fn(),
}));

const performanceMarkMocks = vi.hoisted(() => ({
  markMobilePerformance: vi.fn(),
  measureMobilePerformance: vi.fn(),
}));

vi.mock("expo-router", () => ({
  useRouter: () => ({ back: vi.fn() }),
}));

vi.mock("../../../utils/mobilePerformanceMarks", () => performanceMarkMocks);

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
          <TouchableOpacity
            onPress={() => {
              _props.onBenchmarkEvent?.({
                type: "scroll-activity",
                isScrolling: true,
              });
              _props.onBenchmarkEvent?.({
                type: "tap",
                phase: "press-out-cancel",
                sentenceIndex: 1,
                lookupText: "focus",
                wordIndex: 0,
                tokenIndex: 0,
                durationMs: 240,
                movePx: 18,
                isDragging: true,
                isMomentum: false,
                sinceScrollEndMs: 24,
                sinceMomentumEndMs: null,
                cancelReason: "moved",
              });
              _props.onBenchmarkEvent?.({
                type: "tap",
                phase: "commit",
                sentenceIndex: 1,
                lookupText: "focus",
                wordIndex: 0,
                tokenIndex: 0,
                durationMs: null,
                movePx: null,
                isDragging: false,
                isMomentum: false,
                sinceScrollEndMs: 30,
                sinceMomentumEndMs: null,
              });
              _props.onBenchmarkEvent?.({
                type: "scroll-activity",
                isScrolling: false,
              });
            }}
          >
            <Text>Emit Scroll Run</Text>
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
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it("emits performance marks around benchmark stress runs", () => {
    vi.useFakeTimers();
    vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);
    fireEvent.press(screen.getByText("Async burst"));

    expect(performanceMarkMocks.markMobilePerformance).toHaveBeenCalledWith(
      "reading:benchmark:run:start",
    );

    act(() => {
      vi.advanceTimersByTime(5000);
    });

    expect(performanceMarkMocks.markMobilePerformance).toHaveBeenCalledWith(
      "reading:benchmark:run:end",
    );
    expect(performanceMarkMocks.measureMobilePerformance).toHaveBeenCalledWith(
      "reading:benchmark:run",
      "reading:benchmark:run:start",
      "reading:benchmark:run:end",
    );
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
    expect(
      benchmarkScreenMocks.nativeRendererRenderCount,
    ).toHaveBeenCalledTimes(1);
  });

  it("logs fixture health once for benchmark route captures", () => {
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);

    const healthLogs = consoleInfo.mock.calls.filter(
      ([label]) => label === "[ReadingBenchmark] health",
    );

    expect(healthLogs).toHaveLength(1);
    expect(JSON.parse(String(healthLogs[0]?.[1]))).toMatchObject({
      status: "pass",
      failedCheckCount: 0,
    });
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
    expect(
      benchmarkScreenMocks.nativeRendererRenderCount,
    ).toHaveBeenCalledTimes(2);
  });

  it("runs the pinned chunks benchmark mode", () => {
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);
    fireEvent.press(screen.getByText("Pinned chunks"));

    expect(screen.getByText("Pinned Chunks Renderer")).toBeTruthy();
    expect(screen.getAllByText("Pinned chunks")).toHaveLength(2);
    expect(benchmarkScreenMocks.pinnedRendererRenderCount).toHaveBeenCalled();
    expect(
      consoleInfo.mock.calls.some(
        ([label, payload]) =>
          label === "[ReadingBenchmark] event" &&
          JSON.parse(String(payload)).type === "pinned-chunk-append",
      ),
    ).toBe(true);
  });

  it("includes tap latency summary in scroll-run logs", () => {
    vi.useFakeTimers();
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);

    act(() => {
      vi.advanceTimersByTime(1600);
    });
    fireEvent.press(screen.getByText("Emit Scroll Run"));
    act(() => {
      vi.advanceTimersByTime(900);
    });

    const scrollRunCall = consoleInfo.mock.calls.find(
      ([label]) => label === "[ReadingBenchmark] scroll-run",
    );
    expect(scrollRunCall).toBeTruthy();
    expect(JSON.parse(String(scrollRunCall?.[1]))).toMatchObject({
      tapCommits: 1,
      tapCancels: 1,
      tapSummary: {
        commits: 1,
        pressOutCancels: 1,
        cancelReasons: { moved: 1 },
        draggingCancels: 1,
        nearScrollCancels: 1,
        durationMs: { count: 1, average: 240, max: 240 },
        movePx: { count: 1, average: 18, max: 18 },
      },
    });
  });

  it("can switch the benchmark to a long repeated corpus", () => {
    vi.useFakeTimers();
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);
    fireEvent.press(screen.getByText("Long ×4"));

    const dataLogs = consoleInfo.mock.calls.filter(
      ([label]) => label === "[ReadingBenchmark] data",
    );
    const latestReport = JSON.parse(
      dataLogs[dataLogs.length - 1]?.[1] as string,
    );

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
    fireEvent.press(screen.getByText("Replay probe"));

    expect(benchmarkScreenMocks.jumpToSentence).toHaveBeenCalledWith(0, {
      animated: false,
      align: "center",
    });
    expect(benchmarkScreenMocks.jumpToSentence).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(1000);
    });

    expect(benchmarkScreenMocks.jumpToSentence).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(20000);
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

  it("starts async burst loading and logs stress summaries", () => {
    vi.useFakeTimers();
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);
    fireEvent.press(screen.getByText("Async burst"));

    const startCall = consoleInfo.mock.calls.find(
      ([label]) => label === "[ReadingBenchmark] event",
    );
    expect(startCall).toBeTruthy();
    expect(JSON.parse(String(startCall?.[1]))).toMatchObject({
      type: "background-load-start",
      reason: "async-burst",
    });

    act(() => {
      vi.advanceTimersByTime(2500);
    });

    expect(
      consoleInfo.mock.calls.some(
        ([label]) => label === "[ReadingBenchmark] background-load-summary",
      ),
    ).toBe(true);
    expect(
      consoleInfo.mock.calls.some(
        ([label]) => label === "[ReadingBenchmark] runtime-health",
      ),
    ).toBe(true);
    expect(
      consoleInfo.mock.calls.some(
        ([label]) => label === "[ReadingBenchmark] tap-delivery",
      ),
    ).toBe(true);
  });

  it("runs scroll loading controls with directional resume jumps", () => {
    vi.useFakeTimers();
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);
    fireEvent.press(screen.getByText("Scroll down loading"));

    expect(benchmarkScreenMocks.jumpToSentence).toHaveBeenCalledWith(0, {
      animated: false,
      align: "center",
    });
    expect(
      consoleInfo.mock.calls.some(
        ([label, payload]) =>
          label === "[ReadingBenchmark] event" &&
          JSON.parse(String(payload)).reason === "scroll-down-loading",
      ),
    ).toBe(true);

    act(() => {
      vi.advanceTimersByTime(120);
    });

    expect(benchmarkScreenMocks.jumpToSentence).toHaveBeenCalledWith(
      expect.any(Number),
      { animated: true, align: "center" },
    );
  });

  it("starts tap-while-loading mode for manual tap delivery captures", () => {
    vi.useFakeTimers();
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);
    fireEvent.press(screen.getByText("Tap while loading"));

    expect(
      consoleInfo.mock.calls.some(
        ([label, payload]) =>
          label === "[ReadingBenchmark] event" &&
          JSON.parse(String(payload)).reason === "tap-while-loading",
      ),
    ).toBe(true);
    expect(screen.getAllByText("Tap while loading")).toHaveLength(2);
  });

  it("runs the fixture-only real resume harness", () => {
    vi.useFakeTimers();
    const consoleInfo = vi.spyOn(console, "info").mockImplementation(() => {});

    renderWithProviders(<ReadingBenchmarkScreen />);
    fireEvent.press(screen.getByText("Real resume"));

    expect(screen.getByText("Real resume harness")).toBeTruthy();
    expect(
      consoleInfo.mock.calls.some(
        ([label]) => label === "[ReadingBenchmark] real-resume-bootstrap",
      ),
    ).toBe(true);

    act(() => {
      vi.advanceTimersByTime(320);
    });
    act(() => {
      vi.advanceTimersByTime(1300);
    });

    expect(benchmarkScreenMocks.jumpToSentence).toHaveBeenCalledWith(
      expect.any(Number),
      { animated: false, align: "center" },
    );
    expect(
      consoleInfo.mock.calls.some(
        ([label]) => label === "[ReadingBenchmark] real-resume-summary",
      ),
    ).toBe(true);
  });
});

vi.mock("./ReadingBenchmarkPinnedChunks", async () => {
  const React = await import("react");
  const { Text, View } = await import("react-native");

  return {
    ReadingBenchmarkPinnedChunks: React.forwardRef((props: any, ref: any) => {
      React.useImperativeHandle(ref, () => ({
        jumpToSentence: benchmarkScreenMocks.jumpToSentence,
      }));
      React.useEffect(() => {
        props.onBenchmarkEvent?.({
          type: "pinned-chunk-append",
          chunkIndex: 0,
          mountedChunkCount: 1,
          totalChunkCount: 3,
          nodeStartIndex: 0,
          nodeEndIndex: 4,
          sentenceStartIndex: 0,
          sentenceEndIndex: 7,
          sentenceCount: 8,
          reason: "pinned-chunks",
        });
      }, [props]);
      benchmarkScreenMocks.pinnedRendererRenderCount();
      return (
        <View testID="mock-pinned-chunks-renderer">
          <Text>Pinned Chunks Renderer</Text>
        </View>
      );
    }),
  };
});
