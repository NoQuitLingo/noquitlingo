import { describe, expect, it, vi } from "vitest";
import { DictionaryWorkBudget } from "./workBudget";

const pending = () => {
  let finish!: () => void;
  const completion = new Promise<void>((resolve) => {
    finish = resolve;
  });
  return { completion, finish };
};

describe("dictionary work accounting across retired views", () => {
  it("retains running work and bytes after cancellation until physical completion", async () => {
    const budget = new DictionaryWorkBudget({ active: 1, jobs: 2, bytes: 16 });
    const old = new AbortController();
    const blocked = pending();
    const oldWork = budget.run(old.signal, 16, () => blocked.completion);
    const rejection = expect(oldWork).rejects.toMatchObject({
      code: "cancelled",
    });
    await Promise.resolve();
    old.abort();
    const next = vi.fn(async () => "next");
    const successor = budget.run(new AbortController().signal, 8, next);
    expect(budget.usage).toEqual({ active: 1, queued: 1, bytes: 16 });
    expect(next).not.toHaveBeenCalled();
    await expect(
      budget.acquire(new AbortController().signal, 1),
    ).rejects.toMatchObject({ code: "limit-exceeded" });
    blocked.finish();
    await rejection;
    await expect(successor).resolves.toBe("next");
    expect(budget.usage).toEqual({ active: 0, queued: 0, bytes: 0 });
  });
  it("removes cancelled queued work without stealing a running owner's permit", async () => {
    const budget = new DictionaryWorkBudget({ active: 2, jobs: 3, bytes: 16 });
    const release = await budget.acquire(new AbortController().signal, 16);
    for (let i = 0; i < 20; i++) {
      const controller = new AbortController();
      const queued = budget.acquire(controller.signal, 8);
      controller.abort();
      await expect(queued).rejects.toMatchObject({ code: "cancelled" });
      expect(budget.usage).toEqual({ active: 1, queued: 0, bytes: 16 });
    }
    release();
    release();
    expect(budget.usage).toEqual({ active: 0, queued: 0, bytes: 0 });
  });
  it("releases on actual failure and admits no work for an already retired caller", async () => {
    const budget = new DictionaryWorkBudget({ active: 1, jobs: 1, bytes: 8 });
    await expect(
      budget.run(new AbortController().signal, 8, async () => {
        throw new Error("reader-failed");
      }),
    ).rejects.toThrow("reader-failed");
    const retired = new AbortController();
    retired.abort();
    const work = vi.fn(async () => "not run");
    await expect(budget.run(retired.signal, 8, work)).rejects.toMatchObject({
      code: "cancelled",
    });
    expect(work).not.toHaveBeenCalled();
    expect(budget.usage).toEqual({ active: 0, queued: 0, bytes: 0 });
  });
});
