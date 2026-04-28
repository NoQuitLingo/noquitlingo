import { afterEach, describe, expect, it, vi } from "vitest";

import { withSourceQueryTimeout } from "./queries";

describe("withSourceQueryTimeout", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("rejects instead of leaving a slow source request pending forever", async () => {
    vi.useFakeTimers();

    const promise = withSourceQueryTimeout(
      new Promise(() => undefined),
      1_000,
      "Discover sources",
    );
    const expectedRejection = expect(promise).rejects.toThrow(
      "Discover sources timed out after 1000ms",
    );

    await vi.advanceTimersByTimeAsync(1_000);
    await expectedRejection;
  });

  it("returns fast source responses unchanged", async () => {
    await expect(
      withSourceQueryTimeout(Promise.resolve({ items: [] }), 1_000, "Sources"),
    ).resolves.toEqual({ items: [] });
  });
});
