import { describe, expect, it, vi } from "vitest";
import {
  getReaderLoadRestorePlan,
  getResumeAnchor,
  isReaderBootstrapReady,
  scheduleReaderRestoreSettled,
  shouldSuppressAnchorReportForRestore,
  shouldWaitForStableInitialReaderLoad,
} from "./resume";

describe("getResumeAnchor", () => {
  it("uses resume_anchor sentence indexes without falling back to legacy fields", () => {
    expect(
      getResumeAnchor({
        metadata: {
          resume_anchor: { kind: "sentence", index: 12 },
          resume_locator: { kind: "sentence", sentence_index: 12 },
          resume_sentence_index: 3,
        },
      } as any),
    ).toEqual({ kind: "sentence", index: 12 });
  });

  it("returns a zero-based page anchor from article metadata", () => {
    expect(
      getResumeAnchor({ metadata: { resume_anchor: { kind: "page", index: 4 } } } as any),
    ).toEqual({ kind: "page", index: 4 });
  });

  it("ignores invalid or missing resume indexes", () => {
    expect(getResumeAnchor({ metadata: {} } as any)).toBeNull();
    expect(
      getResumeAnchor({ metadata: { resume_sentence_index: 14 } } as any),
    ).toBeNull();
    expect(
      getResumeAnchor({ metadata: { resume_anchor: { kind: "sentence", index: -1 } } } as any),
    ).toBeNull();
    expect(
      getResumeAnchor({
        metadata: { resume_anchor: { kind: "sentence", index: "bad" } },
      } as any),
    ).toBeNull();
  });
});

describe("shouldWaitForStableInitialReaderLoad", () => {
  it("waits for stable initial html when resuming from a saved sentence", () => {
    expect(
      shouldWaitForStableInitialReaderLoad({ kind: "sentence", index: 8 }),
    ).toBe(true);
  });

  it("waits for stable initial html when resuming from a saved page", () => {
    expect(shouldWaitForStableInitialReaderLoad({ kind: "page", index: 2 })).toBe(
      true,
    );
  });

  it("keeps progressive first paint when opening from the top", () => {
    expect(shouldWaitForStableInitialReaderLoad(null)).toBe(false);
  });
});

describe("getReaderLoadRestorePlan", () => {
  it("prefers the current visible sentence after a live html reload", () => {
    expect(
      getReaderLoadRestorePlan({
        currentSentenceIndex: 27,
        resumeAnchor: { kind: "sentence", index: 8 },
        hasAppliedResume: true,
        shouldRestoreCurrentSentence: true,
      }),
    ).toEqual({
      sentenceIndex: 27,
      behavior: "smooth",
      waitForInteractions: false,
    });
  });

  it("restores the current sentence after any same-article reload once initial resume has run", () => {
    expect(
      getReaderLoadRestorePlan({
        currentSentenceIndex: 27,
        resumeAnchor: { kind: "sentence", index: 8 },
        hasAppliedResume: true,
        shouldRestoreCurrentSentence: false,
      }),
    ).toEqual({
      sentenceIndex: 27,
      behavior: "auto",
      waitForInteractions: false,
    });
  });

  it("restores the initial resume sentence without waiting for navigation interactions", () => {
    expect(
      getReaderLoadRestorePlan({
        currentSentenceIndex: null,
        resumeAnchor: { kind: "sentence", index: 8 },
        hasAppliedResume: false,
        shouldRestoreCurrentSentence: false,
      }),
    ).toEqual({
      sentenceIndex: 8,
      behavior: "auto",
      waitForInteractions: false,
    });
  });

  it("keeps initial resume immediate even if the top sentence was briefly reported visible", () => {
    expect(
      getReaderLoadRestorePlan({
        currentSentenceIndex: 0,
        resumeAnchor: { kind: "sentence", index: 8 },
        hasAppliedResume: false,
        shouldRestoreCurrentSentence: false,
      }),
    ).toEqual({
      sentenceIndex: 8,
      behavior: "auto",
      waitForInteractions: false,
    });
  });

  it("returns null when there is no position to restore", () => {
    expect(
      getReaderLoadRestorePlan({
        currentSentenceIndex: null,
        resumeAnchor: { kind: "sentence", index: 8 },
        hasAppliedResume: true,
        shouldRestoreCurrentSentence: false,
      }),
    ).toBeNull();
  });

  it("does not create a sentence restore plan for page anchors", () => {
    expect(
      getReaderLoadRestorePlan({
        currentSentenceIndex: null,
        resumeAnchor: { kind: "page", index: 2 },
        hasAppliedResume: false,
        shouldRestoreCurrentSentence: false,
      }),
    ).toBeNull();
  });
});

describe("shouldSuppressAnchorReportForRestore", () => {
  it("suppresses anchor reports until programmatic restoration settles", () => {
    expect(shouldSuppressAnchorReportForRestore("restorePending")).toBe(true);
    expect(shouldSuppressAnchorReportForRestore("restoring")).toBe(true);
    expect(shouldSuppressAnchorReportForRestore("restored")).toBe(false);
    expect(shouldSuppressAnchorReportForRestore("idle")).toBe(false);
  });
});

describe("scheduleReaderRestoreSettled", () => {
  it("keeps restore suppression through a post-layout delay and two animation frames", () => {
    let phase = "restoring";
    const timers = new Map<number, () => void>();
    const frames: Array<() => void> = [];
    let nextTimerId = 1;
    const scheduler = {
      setTimeout: vi.fn((callback: () => void, _delay?: number) => {
        const id = nextTimerId++;
        timers.set(id, callback);
        return id;
      }),
      clearTimeout: vi.fn((id: number) => {
        timers.delete(id);
      }),
      requestAnimationFrame: vi.fn((callback: () => void) => {
        frames.push(callback);
        return frames.length;
      }),
    };

    scheduleReaderRestoreSettled(
      () => {
        phase = "restored";
      },
      scheduler,
    );

    expect(scheduler.setTimeout).toHaveBeenCalledWith(expect.any(Function), 180);
    expect(phase).toBe("restoring");

    timers.get(1)?.();
    expect(phase).toBe("restoring");

    frames.shift()?.();
    expect(phase).toBe("restoring");

    frames.shift()?.();
    expect(phase).toBe("restored");
  });
});

describe("isReaderBootstrapReady", () => {
  it("waits for settings hydration before the resumed reader first paint", () => {
    expect(
      isReaderBootstrapReady({
        isInitialContentReady: true,
        shouldWaitForStableInitialLoad: true,
        isAccessTokenReady: true,
        isLookupBootstrapReady: true,
        isSettingsHydrated: false,
      }),
    ).toBe(false);
  });

  it("unblocks the resumed reader once settings hydration finishes", () => {
    expect(
      isReaderBootstrapReady({
        isInitialContentReady: true,
        shouldWaitForStableInitialLoad: true,
        isAccessTokenReady: true,
        isLookupBootstrapReady: true,
        isSettingsHydrated: true,
      }),
    ).toBe(true);
  });

  it("still waits for lookup and token bootstrap during resume", () => {
    expect(
      isReaderBootstrapReady({
        isInitialContentReady: true,
        shouldWaitForStableInitialLoad: true,
        isAccessTokenReady: false,
        isLookupBootstrapReady: true,
        isSettingsHydrated: true,
      }),
    ).toBe(false);

    expect(
      isReaderBootstrapReady({
        isInitialContentReady: true,
        shouldWaitForStableInitialLoad: true,
        isAccessTokenReady: true,
        isLookupBootstrapReady: false,
        isSettingsHydrated: true,
      }),
    ).toBe(false);
  });

  it("keeps non-resume opens blocked only on initial content and settings hydration", () => {
    expect(
      isReaderBootstrapReady({
        isInitialContentReady: true,
        shouldWaitForStableInitialLoad: false,
        isAccessTokenReady: false,
        isLookupBootstrapReady: false,
        isSettingsHydrated: true,
      }),
    ).toBe(true);
  });
});
