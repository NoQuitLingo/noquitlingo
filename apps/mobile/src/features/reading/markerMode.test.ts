import { describe, expect, it, vi } from "vitest";

import {
  buildMarkerModeLookupInput,
  getNextReadingMarkerTapMode,
  openReadingDictionaryTap,
  resolveMarkerModeSentenceIndex,
  shouldOpenDictionaryForReadingTap,
} from "./markerMode";

describe("shouldOpenDictionaryForReadingTap", () => {
  it("keeps content review taps in dictionary mode even when marker mode is enabled", () => {
    expect(
      shouldOpenDictionaryForReadingTap({
        markerModeEnabled: true,
        isContentReviewMode: true,
      }),
    ).toBe(true);
  });

  it("suppresses dictionary opening when marker mode is enabled outside review", () => {
    expect(
      shouldOpenDictionaryForReadingTap({
        markerModeEnabled: true,
        isContentReviewMode: false,
      }),
    ).toBe(false);
  });

  it("suppresses dictionary opening for the first tap immediately after toggling marker mode on", () => {
    const nextTapMode = getNextReadingMarkerTapMode({
      markerModeEnabled: false,
      isContentReviewMode: false,
    });

    expect(nextTapMode).toEqual({
      markerModeEnabled: true,
      isContentReviewMode: false,
    });
    expect(shouldOpenDictionaryForReadingTap(nextTapMode)).toBe(false);
  });
});

describe("resolveMarkerModeSentenceIndex", () => {
  it("uses the renderer-provided sentence index without running the fallback lookup", () => {
    const fallback = vi.fn(() => 99);

    expect(resolveMarkerModeSentenceIndex(12, fallback)).toBe(12);
    expect(fallback).not.toHaveBeenCalled();
  });

  it("falls back when the renderer does not provide a finite sentence index", () => {
    const fallback = vi.fn(() => 7);

    expect(resolveMarkerModeSentenceIndex(undefined, fallback)).toBe(7);
    expect(resolveMarkerModeSentenceIndex(Number.NaN, fallback)).toBe(7);
    expect(fallback).toHaveBeenCalledTimes(2);
  });
});

describe("buildMarkerModeLookupInput", () => {
  it("normalizes the tapped text and creates a stable optimistic key", () => {
    expect(
      buildMarkerModeLookupInput({
        sourceId: "epub:book:1",
        sentenceIndex: 3,
        text: " Big   Deal ",
        sentence: "A big deal happened.",
        now: 12345,
      }),
    ).toEqual({
      key: "temp:epub:book:1:3:big deal:12345",
      text: "big deal",
      sentence: "A big deal happened.",
      sentenceIndex: 3,
      sourceId: "epub:book:1",
    });
  });

  it("returns null for missing source id or text", () => {
    expect(
      buildMarkerModeLookupInput({
        sourceId: "",
        sentenceIndex: 0,
        text: "clarity",
        sentence: "Clarity matters.",
      }),
    ).toBeNull();
    expect(
      buildMarkerModeLookupInput({
        sourceId: "epub:book:1",
        sentenceIndex: 0,
        text: " ",
        sentence: "Clarity matters.",
      }),
    ).toBeNull();
  });
});

describe("openReadingDictionaryTap", () => {
  it("requests modal visibility before starting dictionary lookup work", () => {
    const calls: string[] = [];
    const openModal = vi.fn(() => calls.push("modal"));
    const primeSseHeader = vi.fn(() => calls.push("prime"));
    const explainWordClick = vi.fn(() => calls.push("lookup"));

    openReadingDictionaryTap({
      accessToken: "token-1",
      explainWordClick,
      openModal,
      primeSseHeader,
      sentence: "This is a big deal.",
      sourceId: "epub:book:1",
      sourceTitle: "Example Book",
      chapterTitle: "Chapter Two",
      word: "big deal",
    });

    expect(calls.indexOf("modal")).toBeLessThan(calls.indexOf("lookup"));
    expect(primeSseHeader).toHaveBeenCalledWith("token-1");
    expect(explainWordClick).toHaveBeenCalledWith(
      "big deal",
      "This is a big deal.",
      undefined,
      {
        sourceType: "epub",
        sourceId: "epub:book:1",
        sourceTitle: "Example Book",
        chapterTitle: "Chapter Two",
      },
      undefined,
    );
  });
});
