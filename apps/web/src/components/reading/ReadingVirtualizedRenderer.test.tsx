import { describe, expect, it } from "vitest";

import { getTopSentenceIndexFromContainer } from "./ReadingVirtualizedRenderer";

function fakeContainer(
  top: number,
  bottom: number,
  items: Array<{ index: number; top: number; bottom: number }>,
) {
  return {
    getBoundingClientRect: () => ({ top, bottom }),
    querySelectorAll: () =>
      items.map((item) => ({
        dataset: { sentenceIdx: String(item.index) },
        getBoundingClientRect: () => ({ top: item.top, bottom: item.bottom }),
      })),
  } as unknown as HTMLElement;
}

describe("getTopSentenceIndexFromContainer", () => {
  it("uses the sentence crossing the scroll viewport top", () => {
    const container = fakeContainer(100, 500, [
      { index: 4, top: 80, bottom: 120 },
      { index: 5, top: 130, bottom: 160 },
    ]);

    expect(getTopSentenceIndexFromContainer(container)).toBe(4);
  });

  it("falls back to the first visible sentence below the viewport top", () => {
    const container = fakeContainer(100, 500, [
      { index: 4, top: 40, bottom: 90 },
      { index: 5, top: 130, bottom: 160 },
      { index: 6, top: 170, bottom: 200 },
    ]);

    expect(getTopSentenceIndexFromContainer(container)).toBe(5);
  });
});
