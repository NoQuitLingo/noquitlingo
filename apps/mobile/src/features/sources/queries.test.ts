import { afterEach, describe, expect, it, vi } from "vitest";

import { mobileSourcesQueryKeys, withSourceQueryTimeout } from "./queries";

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

describe("mobileSourcesQueryKeys", () => {
  it("separates lightweight shelf data from cover hydration data", () => {
    expect(mobileSourcesQueryKeys.shelf("account-a", 7, false)).toEqual([
      "mobile-sources",
      "account-a",
      "shelf",
      7,
      "lightweight",
    ]);
    expect(mobileSourcesQueryKeys.shelf("account-a", 7, true)).toEqual([
      "mobile-sources",
      "account-a",
      "shelf",
      7,
      "with-cover",
    ]);
  });

  it("keeps a shelf prefix key for invalidating both shelf variants", () => {
    expect(mobileSourcesQueryKeys.shelf("account-a", 7)).toEqual([
      "mobile-sources",
      "account-a",
      "shelf",
      7,
    ]);
  });
});
