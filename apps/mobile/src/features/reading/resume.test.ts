import { describe, expect, it, vi } from "vitest";
import {
  canLoadReaderNearCollocations,
  canStartReaderCollocationLoading,
  getReaderInitialRestoreDecision,
  getReaderLoadRestorePlan,
  getReaderCollocationSentencesAroundIndex,
  getReaderCollocationPrefetchSentences,
  getReaderRichSentenceWindow,
  getInitialReaderCollocationSentences,
  getResumeAnchor,
  scheduleReaderRestoreSettled,
  shouldSuppressAnchorReportForRestore,
  shouldSuppressReaderProgressReport,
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
      getResumeAnchor({
        metadata: { resume_anchor: { kind: "page", index: 4 } },
      } as any),
    ).toEqual({ kind: "page", index: 4 });
  });

  it("ignores invalid or missing resume indexes", () => {
    expect(getResumeAnchor({ metadata: {} } as any)).toBeNull();
    expect(
      getResumeAnchor({ metadata: { resume_sentence_index: 14 } } as any),
    ).toBeNull();
    expect(
      getResumeAnchor({
        metadata: { resume_anchor: { kind: "sentence", index: -1 } },
      } as any),
    ).toBeNull();
    expect(
      getResumeAnchor({
        metadata: { resume_anchor: { kind: "sentence", index: "bad" } },
      } as any),
    ).toBeNull();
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

describe("getReaderInitialRestoreDecision", () => {
  it("starts a provisional restore while the cached article refreshes", () => {
    expect(
      getReaderInitialRestoreDecision({
        hasAppliedResume: false,
        provisionalSentenceIndex: null,
        readerBootstrapReady: false,
        resumeSentenceIndex: 284,
      }),
    ).toBe("restore-provisional");
  });

  it("commits the provisional position without a second jump when the fresh anchor matches", () => {
    expect(
      getReaderInitialRestoreDecision({
        hasAppliedResume: false,
        provisionalSentenceIndex: 284,
        readerBootstrapReady: true,
        resumeSentenceIndex: 284,
      }),
    ).toBe("commit-provisional");
  });

  it("corrects the position only when the refreshed anchor actually changes", () => {
    expect(
      getReaderInitialRestoreDecision({
        hasAppliedResume: false,
        provisionalSentenceIndex: 280,
        readerBootstrapReady: true,
        resumeSentenceIndex: 284,
      }),
    ).toBe("restore-final");
  });

  it("does not repeat an applied or missing resume", () => {
    expect(
      getReaderInitialRestoreDecision({
        hasAppliedResume: true,
        provisionalSentenceIndex: 284,
        readerBootstrapReady: true,
        resumeSentenceIndex: 284,
      }),
    ).toBe("none");
    expect(
      getReaderInitialRestoreDecision({
        hasAppliedResume: false,
        provisionalSentenceIndex: null,
        readerBootstrapReady: false,
        resumeSentenceIndex: null,
      }),
    ).toBe("none");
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

describe("shouldSuppressReaderProgressReport", () => {
  it("keeps passive restored layouts from replacing the saved resume anchor", () => {
    expect(
      shouldSuppressReaderProgressReport({
        hasPendingInitialRestore: false,
        restorePhase: "restored",
        resumeRequestKey: "chapter:continue:1",
        userOwnedResumeRequestKey: null,
      }),
    ).toBe(true);
    expect(
      shouldSuppressReaderProgressReport({
        hasPendingInitialRestore: false,
        restorePhase: "restored",
        resumeRequestKey: "chapter:continue:1",
        userOwnedResumeRequestKey: "chapter:continue:1",
      }),
    ).toBe(false);
  });

  it("still suppresses pending restores and does not gate fresh reads", () => {
    expect(
      shouldSuppressReaderProgressReport({
        hasPendingInitialRestore: true,
        restorePhase: "restoring",
        resumeRequestKey: "chapter:continue:1",
        userOwnedResumeRequestKey: "chapter:continue:1",
      }),
    ).toBe(true);
    expect(
      shouldSuppressReaderProgressReport({
        hasPendingInitialRestore: false,
        restorePhase: "idle",
        resumeRequestKey: null,
        userOwnedResumeRequestKey: null,
      }),
    ).toBe(false);
  });
});

describe("scheduleReaderRestoreSettled", () => {
  it("settles after two animation frames and the settle delay", () => {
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

    scheduleReaderRestoreSettled(() => {
      phase = "restored";
    }, scheduler);

    expect(scheduler.requestAnimationFrame).toHaveBeenCalledTimes(1);
    expect(phase).toBe("restoring");

    frames.shift()?.();
    expect(phase).toBe("restoring");
    expect(scheduler.requestAnimationFrame).toHaveBeenCalledTimes(2);

    frames.shift()?.();
    expect(phase).toBe("restoring");

    const settleCallbacks = Array.from(timers.values());
    settleCallbacks[settleCallbacks.length - 1]?.();
    expect(phase).toBe("restored");
  });

  it("does not release restore suppression before the settle delay", () => {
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
      900,
    );

    frames.shift()?.();
    frames.shift()?.();

    expect(phase).toBe("restoring");
    expect(scheduler.setTimeout).toHaveBeenCalledWith(
      expect.any(Function),
      900,
    );

    const settleCallbacks = Array.from(timers.values());
    settleCallbacks[settleCallbacks.length - 1]?.();

    expect(phase).toBe("restored");
  });

  it("settles with a timeout fallback if animation frames do not run", () => {
    let phase = "restoring";
    const timers = new Map<number, () => void>();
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
      requestAnimationFrame: vi.fn((_callback: () => void) => 1),
    };

    scheduleReaderRestoreSettled(() => {
      phase = "restored";
    }, scheduler);

    expect(phase).toBe("restoring");
    expect(scheduler.setTimeout).toHaveBeenCalledWith(
      expect.any(Function),
      500,
    );

    timers.get(1)?.();

    expect(phase).toBe("restored");
  });
});

describe("canStartReaderCollocationLoading", () => {
  it("starts immediately for non-resume opens", () => {
    expect(
      canStartReaderCollocationLoading({
        readerBootstrapReady: true,
        resumeAnchor: null,
        restorePhase: "idle",
      }),
    ).toBe(true);
  });

  it("waits for resumed sentence restoration to settle", () => {
    expect(
      canStartReaderCollocationLoading({
        readerBootstrapReady: true,
        resumeAnchor: { kind: "sentence", index: 8 },
        restorePhase: "restorePending",
      }),
    ).toBe(false);
    expect(
      canStartReaderCollocationLoading({
        readerBootstrapReady: true,
        resumeAnchor: { kind: "sentence", index: 8 },
        restorePhase: "restoring",
      }),
    ).toBe(true);
    expect(
      canStartReaderCollocationLoading({
        readerBootstrapReady: true,
        resumeAnchor: { kind: "sentence", index: 8 },
        restorePhase: "restored",
      }),
    ).toBe(true);
  });

  it("waits for reader bootstrap before starting collocation work", () => {
    expect(
      canStartReaderCollocationLoading({
        readerBootstrapReady: false,
        resumeAnchor: null,
        restorePhase: "idle",
      }),
    ).toBe(false);
  });
});

describe("canLoadReaderNearCollocations", () => {
  it("waits for a resumed reader to settle before following viewport shifts", () => {
    const base = {
      readerBootstrapReady: true,
      resumeAnchor: { kind: "sentence" as const, index: 8 },
    };

    expect(
      canLoadReaderNearCollocations({ ...base, restorePhase: "restoring" }),
    ).toBe(false);
    expect(
      canLoadReaderNearCollocations({ ...base, restorePhase: "restored" }),
    ).toBe(true);
  });

  it("still follows the viewport immediately for a fresh open", () => {
    expect(
      canLoadReaderNearCollocations({
        readerBootstrapReady: true,
        resumeAnchor: null,
        restorePhase: "idle",
      }),
    ).toBe(true);
  });
});

describe("reader collocation loading windows", () => {
  const sentences = Array.from(
    { length: 80 },
    (_, index) => `Sentence ${index}`,
  );

  it("loads enough previous sentences to keep the top visible viewport highlighted", () => {
    expect(
      getInitialReaderCollocationSentences(sentences, {
        kind: "sentence",
        index: 40,
      }),
    ).toEqual(sentences.slice(32, 56));
  });

  it("uses a small top-window for non-resume opens", () => {
    expect(getInitialReaderCollocationSentences(sentences, null)).toEqual(
      sentences.slice(0, 6),
    );
  });

  it("loads around the visible sentence and prefetches only the next window", () => {
    expect(getReaderCollocationSentencesAroundIndex(sentences, 20)).toEqual(
      sentences.slice(12, 36),
    );
    expect(getReaderCollocationPrefetchSentences(sentences, 20)).toEqual(
      sentences.slice(36, 42),
    );
  });

  it("keeps a compact stable rich window after the initial window expands", () => {
    expect(
      getReaderRichSentenceWindow({
        isExpanded: true,
        resumeSentenceIndex: 4,
        visibleSentenceIndex: 20,
      }),
    ).toEqual({ centerIndex: 18, before: 8, after: 15 });

    expect(
      getReaderRichSentenceWindow({
        isExpanded: false,
        resumeSentenceIndex: 4,
        visibleSentenceIndex: 20,
      }),
    ).toEqual({ centerIndex: 20, before: 0, after: 0 });
  });

  it("does not move the expanded rich window for every single visible sentence", () => {
    expect(
      getReaderRichSentenceWindow({
        isExpanded: true,
        resumeSentenceIndex: 4,
        visibleSentenceIndex: 18,
      }),
    ).toEqual(
      getReaderRichSentenceWindow({
        isExpanded: true,
        resumeSentenceIndex: 4,
        visibleSentenceIndex: 23,
      }),
    );
  });

  it("keeps overlap with the previous compact viewport when the center advances", () => {
    const window = getReaderRichSentenceWindow({
      isExpanded: true,
      resumeSentenceIndex: 4,
      visibleSentenceIndex: 30,
    });

    expect(window).toEqual({ centerIndex: 30, before: 8, after: 15 });
    expect(
      window ? window.centerIndex - window.before : null,
    ).toBeLessThanOrEqual(24);
  });
});
