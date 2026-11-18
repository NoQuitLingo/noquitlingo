import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.resetModules();
});

describe("opt-in local startup timeline", () => {
  it("does not emit anything by default", async () => {
    vi.stubEnv("EXPO_PUBLIC_STARTUP_TIMELINE", "");
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { markStartupPhase } = await import("./startupTimeline");
    markStartupPhase("auth-admitted");
    expect(log).not.toHaveBeenCalled();
  });
  it("records fixed numeric observations only, deduplicates and bounds repeats", async () => {
    vi.stubEnv("EXPO_PUBLIC_STARTUP_TIMELINE", "true");
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    const { markStartupPhase } = await import("./startupTimeline");
    markStartupPhase("auth-admitted");
    markStartupPhase("auth-admitted");
    markStartupPhase("private-url-or-content" as never);
    for (let i = 0; i < 100; i++) markStartupPhase("home-focus", false);
    const records = log.mock.calls.map((call) => JSON.parse(call[1] as string));
    expect(records).toHaveLength(64);
    expect(records.filter((r) => r.phase === "auth-admitted")).toHaveLength(1);
    expect(records[0].phase).toBe("js-entry");
    for (const record of records) {
      expect(Object.keys(record).sort()).toEqual([
        "elapsedMs",
        "phase",
        "sequence",
        "wallMs",
      ]);
      expect(record.elapsedMs).toBeGreaterThanOrEqual(0);
    }
  });
  it("cannot break startup when the local sink fails", async () => {
    vi.stubEnv("EXPO_PUBLIC_STARTUP_TIMELINE", "true");
    vi.spyOn(console, "info").mockImplementation(() => {
      throw new Error("sink unavailable");
    });
    const { markStartupPhase } = await import("./startupTimeline");
    expect(() => markStartupPhase("shell-layout")).not.toThrow();
  });
});
