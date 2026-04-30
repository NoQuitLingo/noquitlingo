import { describe, expect, it } from "vitest";
import {
  getReaderLoadRestorePlan,
  getResumeSentenceIndex,
  isReaderBootstrapReady,
  shouldWaitForStableInitialReaderLoad,
} from "./resume";

describe("getResumeSentenceIndex", () => {
  it("prefers resume_locator sentence indexes over legacy resume_sentence_index", () => {
    expect(
      getResumeSentenceIndex({
        metadata: {
          resume_locator: { kind: "sentence", sentence_index: 12 },
          resume_sentence_index: 3,
        },
      } as any),
    ).toBe(12);
  });

  it("returns a zero-based resume sentence index from article metadata", () => {
    expect(
      getResumeSentenceIndex({ metadata: { resume_sentence_index: 14 } } as any),
    ).toBe(14);
  });

  it("ignores invalid or missing resume indexes", () => {
    expect(getResumeSentenceIndex({ metadata: {} } as any)).toBeNull();
    expect(
      getResumeSentenceIndex({ metadata: { resume_sentence_index: -1 } } as any),
    ).toBeNull();
    expect(
      getResumeSentenceIndex({ metadata: { resume_sentence_index: "bad" } } as any),
    ).toBeNull();
    expect(
      getResumeSentenceIndex({
        metadata: { resume_locator: { kind: "page", page_index: 4 } },
      } as any),
    ).toBeNull();
  });
});

describe("shouldWaitForStableInitialReaderLoad", () => {
  it("waits for stable initial html when resuming from a saved sentence", () => {
    expect(shouldWaitForStableInitialReaderLoad(8)).toBe(true);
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
        resumeSentenceIndex: 8,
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
        resumeSentenceIndex: 8,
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
        resumeSentenceIndex: 8,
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
        resumeSentenceIndex: 8,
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
        resumeSentenceIndex: 8,
        hasAppliedResume: true,
        shouldRestoreCurrentSentence: false,
      }),
    ).toBeNull();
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
