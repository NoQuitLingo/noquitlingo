import { expect, it, vi } from "vitest";
import type { ContentOcrResponse } from "@lumoralingo/api";
import { retainOcrPages, waitForOcrPoll } from "./ocrReaderState";
it("keeps at most five nearby OCR projections while traversing a large book", () => {
  let pages: Record<number, ContentOcrResponse> = {};
  for (let index = 0; index < 1000; index++) {
    pages = retainOcrPages(pages, index, {
      source_id: "comic:book:0",
      status: "missing",
      target: { kind: "page", id: String(index) },
    });
    expect(Object.keys(pages).length).toBeLessThanOrEqual(5);
  }
  expect(retainOcrPages(pages, 0)).toEqual({});
  expect(retainOcrPages(pages, 999)).toBe(pages);
});
it("cancels the poll delay without leaving timers behind", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AbortController();
    const pending = waitForOcrPoll(controller.signal);
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    controller.abort();
    await rejected;
    expect(vi.getTimerCount()).toBe(0);
    await expect(waitForOcrPoll(controller.signal)).rejects.toMatchObject({
      name: "AbortError",
    });
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
