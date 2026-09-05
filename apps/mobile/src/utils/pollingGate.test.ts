import { describe, expect, it, vi } from "vitest";
import { createPollingGate } from "./pollingGate";

const deferred = () => {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
};

describe("polling gate", () => {
  it("drops overlapping ticks and restarted callbacks without queuing a burst", async () => {
    const gate = createPollingGate();
    const pending = deferred();
    const first = vi.fn(() => pending.promise);
    const nextGeneration = vi.fn(async () => undefined);
    const request = gate(first);
    await Promise.all([
      gate(first),
      gate(nextGeneration),
      gate(nextGeneration),
    ]);
    expect(first).toHaveBeenCalledTimes(1);
    expect(nextGeneration).not.toHaveBeenCalled();
    pending.resolve();
    await request;
    expect(nextGeneration).not.toHaveBeenCalled();
    await gate(nextGeneration);
    expect(nextGeneration).toHaveBeenCalledTimes(1);
  });

  it("releases the gate after rejection or a synchronous throw", async () => {
    const gate = createPollingGate();
    await expect(
      gate(() => Promise.reject(new Error("offline"))),
    ).rejects.toThrow("offline");
    await expect(
      gate(() => {
        throw new Error("sync");
      }),
    ).rejects.toThrow("sync");
    const recovered = vi.fn(async () => undefined);
    await gate(recovered);
    expect(recovered).toHaveBeenCalledTimes(1);
  });

  it("does not serialize unrelated owners", async () => {
    const pending = deferred();
    const first = createPollingGate()(() => pending.promise);
    const second = vi.fn(async () => undefined);
    await createPollingGate()(second);
    expect(second).toHaveBeenCalledTimes(1);
    pending.resolve();
    await first;
  });
});
