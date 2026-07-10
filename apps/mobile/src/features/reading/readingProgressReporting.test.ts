import { describe, expect, it, vi } from "vitest";

import {
  flushReadingOnBlur,
  reportReadingAnchor,
  settleReadingRestore,
  shouldImmediatelyFlushReadingAnchor,
} from "./readingProgressReporting";

describe("shouldImmediatelyFlushReadingAnchor", () => {
  it("marks the only semantic anchor for immediate persistence", () => {
    expect(shouldImmediatelyFlushReadingAnchor(0, 1)).toBe(true);
  });

  it("marks only the final anchor in a multi-anchor unit", () => {
    expect(shouldImmediatelyFlushReadingAnchor(1, 3)).toBe(false);
    expect(shouldImmediatelyFlushReadingAnchor(2, 3)).toBe(true);
  });

  it("rejects invalid indices and totals", () => {
    expect(shouldImmediatelyFlushReadingAnchor(-1, 1)).toBe(false);
    expect(shouldImmediatelyFlushReadingAnchor(0, 0)).toBe(false);
    expect(shouldImmediatelyFlushReadingAnchor(0.5, 1)).toBe(false);
    expect(shouldImmediatelyFlushReadingAnchor(0, 1.5)).toBe(false);
  });
});

describe("reportReadingAnchor", () => {
  it("reports a final anchor as immediate", () => {
    const report = vi.fn();

    expect(
      reportReadingAnchor({
        index: 2,
        total: 3,
        suppressed: false,
        isContentReviewMode: false,
        report,
      }),
    ).toBe(true);
    expect(report).toHaveBeenCalledWith(2, { immediate: true });
  });

  it("does not report during restore suppression or content review", () => {
    const report = vi.fn();

    expect(
      reportReadingAnchor({
        index: 0,
        total: 1,
        suppressed: true,
        isContentReviewMode: false,
        report,
      }),
    ).toBe(false);
    expect(
      reportReadingAnchor({
        index: 0,
        total: 1,
        suppressed: false,
        isContentReviewMode: true,
        report,
      }),
    ).toBe(false);
    expect(report).not.toHaveBeenCalled();
  });
});

describe("settleReadingRestore", () => {
  it("unsuppresses, updates the phase, then force-publishes the active renderer", () => {
    const calls: string[] = [];

    settleReadingRestore({
      isPageReader: false,
      setProgressSuppressed: () => calls.push("unsuppress"),
      setRestorePhase: () => calls.push("restored"),
      proseRenderer: {
        publishCurrentAnchor: () => calls.push("publish-prose"),
      },
      pageRenderer: {
        publishCurrentAnchor: () => calls.push("publish-page"),
      },
    });

    expect(calls).toEqual(["unsuppress", "restored", "publish-prose"]);
  });
});

describe("flushReadingOnBlur", () => {
  it("flushes progress and activity without waiting for navigation", () => {
    const flushProgress = vi.fn().mockResolvedValue(undefined);
    const flushActivity = vi.fn().mockResolvedValue(undefined);

    flushReadingOnBlur({ flushProgress, flushActivity });

    expect(flushProgress).toHaveBeenCalledTimes(1);
    expect(flushActivity).toHaveBeenCalledTimes(1);
  });
});
