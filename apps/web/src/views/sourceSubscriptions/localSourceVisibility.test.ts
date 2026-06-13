import { describe, expect, it } from "vitest";

import { shouldIncludeSubscriptionInLibrary } from "./localSourceVisibility";

describe("shouldIncludeSubscriptionInLibrary", () => {
  it("hides non-builtin subscriptions from the local-first library", () => {
    expect(
      shouldIncludeSubscriptionInLibrary({
        sourceId: "podcast:rss:abc",
        localShelfItemCount: 0,
        isDesktopRuntime: true,
        backendOverrideEnabled: true,
      }),
    ).toBe(false);
  });

  it("keeps empty builtin local sources visible in normal backend mode", () => {
    expect(
      shouldIncludeSubscriptionInLibrary({
        sourceId: "builtin:reading:local",
        localShelfItemCount: 0,
        isDesktopRuntime: true,
        backendOverrideEnabled: false,
      }),
    ).toBe(true);
  });

  it("keeps empty builtin local sources visible in desktop backend override mode", () => {
    expect(
      shouldIncludeSubscriptionInLibrary({
        sourceId: "builtin:audiobook:local",
        localShelfItemCount: 0,
        isDesktopRuntime: true,
        backendOverrideEnabled: true,
      }),
    ).toBe(true);
  });
});
