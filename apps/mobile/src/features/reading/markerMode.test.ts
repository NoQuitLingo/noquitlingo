import { describe, expect, it } from "vitest";

import {
  buildMarkerModeLookupInput,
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
