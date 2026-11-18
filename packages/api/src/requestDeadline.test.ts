import { afterEach, describe, expect, it, vi } from "vitest";
import { RequestTimeoutError, runWithRequestDeadline } from "./requestDeadline";
afterEach(() => vi.useRealTimers());

describe("bounded requests", () => {
  it("settles a stalled adapter and aborts its signal", async () => {
    vi.useFakeTimers();
    let signal!: AbortSignal;
    const request = runWithRequestDeadline((active) => {
      signal = active;
      return new Promise(() => undefined);
    }, 15_000);
    const rejected =
      expect(request).rejects.toBeInstanceOf(RequestTimeoutError);
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
    expect(signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a request through the parent without mistaking cancellation for timeout", async () => {
    const parent = new AbortController();
    const pending = runWithRequestDeadline(
      () => new Promise(() => undefined),
      15_000,
      parent.signal,
    );
    parent.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    const work = vi.fn();
    await expect(
      runWithRequestDeadline(work, 15_000, parent.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(work).not.toHaveBeenCalled();
  });

  it("does not retain timers after a successful response", async () => {
    vi.useFakeTimers();
    await expect(
      runWithRequestDeadline(async () => "ready", 15_000),
    ).resolves.toBe("ready");
    expect(vi.getTimerCount()).toBe(0);
  });
});
