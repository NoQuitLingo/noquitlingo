import { describe, expect, it } from "vitest";
import {
  createSentenceAnchorRegistry,
  getActiveSentenceIndex,
  getSentenceScrollPlan,
  registerSentenceLayout,
  registerSentenceOwner,
} from "./sentenceAnchors";

describe("sentence anchor registry", () => {
  it("registers paragraph ownership for sentence indices", () => {
    const registry = createSentenceAnchorRegistry();

    registerSentenceOwner(registry, 8, 3);
    registerSentenceOwner(registry, 9, 3);

    expect(getSentenceScrollPlan(registry, 8)).toEqual({
      kind: "coarse",
      sentenceIndex: 8,
      itemIndex: 3,
      requiresMeasurement: true,
    });
    expect(getSentenceScrollPlan(registry, 9)).toEqual({
      kind: "coarse",
      sentenceIndex: 9,
      itemIndex: 3,
      requiresMeasurement: true,
    });
  });

  it("returns a fine jump plan once sentence layout is measured", () => {
    const registry = createSentenceAnchorRegistry();

    registerSentenceOwner(registry, 8, 3);
    registerSentenceLayout(registry, 8, 96);

    expect(getSentenceScrollPlan(registry, 8)).toEqual({
      kind: "fine",
      sentenceIndex: 8,
      itemIndex: 3,
      offsetWithinItem: 96,
      requiresMeasurement: false,
    });
  });

  it("returns null when a sentence anchor has not been registered", () => {
    const registry = createSentenceAnchorRegistry();

    expect(getSentenceScrollPlan(registry, 99)).toBeNull();
  });

  it("resolves the currently visible sentence from measured anchor positions", () => {
    const registry = createSentenceAnchorRegistry();

    registerSentenceOwner(registry, 8, 3);
    registerSentenceOwner(registry, 9, 3);
    registerSentenceLayout(registry, 8, 12);
    registerSentenceLayout(registry, 9, 148);

    expect(
      getActiveSentenceIndex(registry, new Map([[3, 20]]), 0, 0),
    ).toBe(8);
    expect(
      getActiveSentenceIndex(registry, new Map([[3, 20]]), 150, 0),
    ).toBe(9);
  });

  it("chooses the first measured sentence at or after the viewport anchor", () => {
    const registry = createSentenceAnchorRegistry();

    registerSentenceOwner(registry, 8, 3);
    registerSentenceOwner(registry, 9, 3);
    registerSentenceLayout(registry, 8, 100);
    registerSentenceLayout(registry, 9, 300);

    expect(
      getActiveSentenceIndex(registry, new Map([[3, 0]]), 80, 32),
    ).toBe(9);
  });
});
