import { describe, expect, it } from "vitest";

import { shouldIncludeSubscriptionInLibrary } from "./localSourceVisibility";

describe("shouldIncludeSubscriptionInLibrary", () => {
  it("keeps non-builtin subscriptions visible", () => {
    expect(
      shouldIncludeSubscriptionInLibrary({
        sourceId: "podcast:rss:abc",
        localShelfItemCount: 0,
        isDesktopRuntime: true,
        backendOverrideEnabled: true,
      }),
    ).toBe(true);
  });

  it("hides empty builtin local sources in normal backend mode", () => {
    expect(
      shouldIncludeSubscriptionInLibrary({
        sourceId: "builtin:reading:local",
        localShelfItemCount: 0,
        isDesktopRuntime: true,
        backendOverrideEnabled: false,
      }),
    ).toBe(false);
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
