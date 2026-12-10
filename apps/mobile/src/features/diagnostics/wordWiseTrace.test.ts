import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("local WordWise trace", () => {
  it("is silent unless the build opts in", async () => {
    vi.stubEnv("EXPO_PUBLIC_WORDWISE_TRACE", "");
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { startWordWiseTrace } = await import("./wordWiseTrace");
    expect(startWordWiseTrace(5)).toBeUndefined();
    expect(log).not.toHaveBeenCalled();
  });

  it("correlates bounded allowlisted events without logging content", async () => {
    vi.stubEnv("EXPO_PUBLIC_WORDWISE_TRACE", "true");
    vi.spyOn(Date, "now").mockReturnValue(1234);
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { startWordWiseTrace, recordWordWisePlacement } =
      await import("./wordWiseTrace");
    const trace = startWordWiseTrace(5)!;
    trace.record("request-failed", 503);
    trace.record("request-failed", 429);
    trace.record("private term" as never);
    recordWordWisePlacement(trace.id, "native-label-layout");
    startWordWiseTrace(7);
    recordWordWisePlacement(trace.id, "native-probe-invalid");

    expect(log.mock.calls.map(([, row]) => JSON.parse(row))).toEqual([
      {
        attempt: 1,
        sentenceIndex: 5,
        stage: "marker-tap",
        wallMs: 1234,
        elapsedMs: 0,
      },
      {
        attempt: 1,
        sentenceIndex: 5,
        stage: "request-failed",
        wallMs: 1234,
        elapsedMs: 0,
        httpStatus: 503,
      },
      {
        attempt: 1,
        sentenceIndex: 5,
        stage: "native-label-layout",
        wallMs: 1234,
        elapsedMs: 0,
      },
      {
        attempt: 2,
        sentenceIndex: 7,
        stage: "marker-tap",
        wallMs: 1234,
        elapsedMs: 0,
      },
    ]);
    for (let i = 0; i < 300; i++) startWordWiseTrace(7);
    expect(log).toHaveBeenCalledTimes(256);
  });
});
