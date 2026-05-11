import { afterEach, describe, expect, it, vi } from "vitest";

import {
  markMobilePerformance,
  measureMobilePerformance,
} from "./mobilePerformanceMarks";

describe("mobilePerformanceMarks", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("marks mobile performance entries when performance.mark is available", () => {
    const markSpy = vi.fn();
    vi.stubGlobal("performance", { mark: markSpy });

    markMobilePerformance("reading:scroll:start");

    expect(markSpy).toHaveBeenCalledWith("reading:scroll:start");
  });

  it("measures mobile performance entries when performance.measure is available", () => {
    const measureSpy = vi.fn();
    vi.stubGlobal("performance", { measure: measureSpy });

    measureMobilePerformance(
      "reading:scroll",
      "reading:scroll:start",
      "reading:scroll:end",
    );

    expect(measureSpy).toHaveBeenCalledWith(
      "reading:scroll",
      "reading:scroll:start",
      "reading:scroll:end",
    );
  });

  it("no-ops safely when mobile performance APIs are unavailable", () => {
    vi.stubGlobal("performance", {});

    expect(() => markMobilePerformance("reading:scroll:start")).not.toThrow();
    expect(() =>
      measureMobilePerformance(
        "reading:scroll",
        "reading:scroll:start",
        "reading:scroll:end",
      ),
    ).not.toThrow();
  });
});
