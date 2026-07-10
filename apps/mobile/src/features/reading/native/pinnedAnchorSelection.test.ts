import { describe, expect, it } from "vitest";

import {
  resolvePinnedCurrentSentenceAnchor,
  shouldPublishPinnedAnchor,
} from "./pinnedAnchorSelection";

describe("resolvePinnedCurrentSentenceAnchor", () => {
  it("returns null when no sentences are in view", () => {
    expect(
      resolvePinnedCurrentSentenceAnchor({
        range: { sentenceStartIndex: null, sentenceEndIndex: null },
        offsetY: 0,
        viewportHeight: 600,
        contentHeight: 1200,
        isFinalChunkMounted: true,
      }),
    ).toEqual({ anchor: null, shouldAppendMore: false });
  });

  it("reports the top-visible sentence during normal scroll", () => {
    expect(
      resolvePinnedCurrentSentenceAnchor({
        range: { sentenceStartIndex: 10, sentenceEndIndex: 14 },
        offsetY: 200,
        viewportHeight: 600,
        contentHeight: 4000,
        isFinalChunkMounted: false,
      }),
    ).toEqual({ anchor: 10, shouldAppendMore: false });
  });

  it("reports the final sentence when chapter fits in one screen and all chunks are mounted", () => {
    expect(
      resolvePinnedCurrentSentenceAnchor({
        range: { sentenceStartIndex: 0, sentenceEndIndex: 4 },
        offsetY: 0,
        viewportHeight: 800,
        contentHeight: 540,
        isFinalChunkMounted: true,
      }),
    ).toEqual({ anchor: 4, shouldAppendMore: false });
  });

  it("does not infer completion before viewport and content geometry are measured", () => {
    expect(
      resolvePinnedCurrentSentenceAnchor({
        range: { sentenceStartIndex: 0, sentenceEndIndex: 100 },
        offsetY: 0,
        viewportHeight: 0,
        contentHeight: 5000,
        isFinalChunkMounted: true,
      }),
    ).toEqual({ anchor: 0, shouldAppendMore: false });
    expect(
      resolvePinnedCurrentSentenceAnchor({
        range: { sentenceStartIndex: 0, sentenceEndIndex: 100 },
        offsetY: 0,
        viewportHeight: 800,
        contentHeight: 0,
        isFinalChunkMounted: true,
      }),
    ).toEqual({ anchor: 0, shouldAppendMore: false });
  });

  it("requests more chunks instead of saving the end anchor when the chapter looks short but more chunks remain", () => {
    const result = resolvePinnedCurrentSentenceAnchor({
      range: { sentenceStartIndex: 0, sentenceEndIndex: 4 },
      offsetY: 0,
      viewportHeight: 800,
      contentHeight: 540,
      isFinalChunkMounted: false,
    });

    expect(result.shouldAppendMore).toBe(true);
    expect(result.anchor).toBe(0);
  });

  it("does not let force publishing turn an unmounted final chunk into a final anchor", () => {
    const result = resolvePinnedCurrentSentenceAnchor({
      range: { sentenceStartIndex: 0, sentenceEndIndex: 4 },
      offsetY: 0,
      viewportHeight: 800,
      contentHeight: 540,
      isFinalChunkMounted: false,
    });

    expect(result).toEqual({ anchor: 0, shouldAppendMore: true });
    expect(
      shouldPublishPinnedAnchor({
        anchor: result.anchor,
        lastAnchor: result.anchor,
        forcePublish: true,
      }),
    ).toBe(true);
  });

  it("reports the final visible sentence when scrolled to the true bottom of a fully mounted chapter", () => {
    expect(
      resolvePinnedCurrentSentenceAnchor({
        range: { sentenceStartIndex: 92, sentenceEndIndex: 100 },
        offsetY: 9400,
        viewportHeight: 600,
        contentHeight: 10000,
        isFinalChunkMounted: true,
      }),
    ).toEqual({ anchor: 100, shouldAppendMore: false });
  });

  it("does not report the end anchor when sitting at a chunk-boundary bottom but the final chunk is not mounted yet", () => {
    const result = resolvePinnedCurrentSentenceAnchor({
      range: { sentenceStartIndex: 88, sentenceEndIndex: 96 },
      offsetY: 5400,
      viewportHeight: 600,
      contentHeight: 6000,
      isFinalChunkMounted: false,
    });

    expect(result.anchor).toBe(88);
    expect(result.shouldAppendMore).toBe(true);
  });

  it("returns to the top-visible anchor after the user scrolls back up from the bottom", () => {
    const atBottom = resolvePinnedCurrentSentenceAnchor({
      range: { sentenceStartIndex: 92, sentenceEndIndex: 100 },
      offsetY: 9400,
      viewportHeight: 600,
      contentHeight: 10000,
      isFinalChunkMounted: true,
    });
    expect(atBottom.anchor).toBe(100);

    const afterScrollBack = resolvePinnedCurrentSentenceAnchor({
      range: { sentenceStartIndex: 20, sentenceEndIndex: 24 },
      offsetY: 1800,
      viewportHeight: 600,
      contentHeight: 10000,
      isFinalChunkMounted: true,
    });
    expect(afterScrollBack.anchor).toBe(20);
    expect(afterScrollBack.shouldAppendMore).toBe(false);
  });

  it("treats viewport reaching content height within epsilon as true bottom", () => {
    expect(
      resolvePinnedCurrentSentenceAnchor({
        range: { sentenceStartIndex: 92, sentenceEndIndex: 100 },
        offsetY: 9399.6,
        viewportHeight: 600,
        contentHeight: 10000,
        isFinalChunkMounted: true,
        epsilon: 1,
      }),
    ).toEqual({ anchor: 100, shouldAppendMore: false });
  });

  it("falls back to the end index when only the end index is known", () => {
    expect(
      resolvePinnedCurrentSentenceAnchor({
        range: { sentenceStartIndex: null, sentenceEndIndex: 7 },
        offsetY: 0,
        viewportHeight: 600,
        contentHeight: 540,
        isFinalChunkMounted: true,
      }),
    ).toEqual({ anchor: 7, shouldAppendMore: false });
  });

  it("publishes the same final anchor again only when explicitly forced", () => {
    expect(
      shouldPublishPinnedAnchor({
        anchor: 4,
        lastAnchor: 4,
      }),
    ).toBe(false);
    expect(
      shouldPublishPinnedAnchor({
        anchor: 4,
        lastAnchor: 4,
        forcePublish: true,
      }),
    ).toBe(true);
  });
});
