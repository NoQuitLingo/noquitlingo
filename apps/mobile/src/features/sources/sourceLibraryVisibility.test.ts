import { describe, expect, it } from "vitest";

import {
  isBuiltinLocalSource,
  shouldIncludeSubscriptionInLibrary,
} from "./sourceLibraryVisibility";

describe("sourceLibraryVisibility", () => {
  it("identifies built-in local sources", () => {
    expect(isBuiltinLocalSource("builtin:reading:local")).toBe(true);
    expect(isBuiltinLocalSource("builtin:audiobook:local")).toBe(true);
    expect(isBuiltinLocalSource("reading:remote:index")).toBe(false);
  });

  it("always includes non-built-in sources", () => {
    expect(
      shouldIncludeSubscriptionInLibrary({
        sourceId: "podcast:rss:abc",
        localShelfItemCount: 0,
        isDesktopRuntime: false,
        backendOverrideEnabled: false,
      }),
    ).toBe(true);
  });

  it("hides built-in local sources with zero items by default", () => {
    expect(
      shouldIncludeSubscriptionInLibrary({
        sourceId: "builtin:reading:local",
        localShelfItemCount: 0,
        isDesktopRuntime: false,
        backendOverrideEnabled: false,
      }),
    ).toBe(false);
  });

  it("keeps built-in local sources visible when count is unknown or positive", () => {
    expect(
      shouldIncludeSubscriptionInLibrary({
        sourceId: "builtin:reading:local",
        localShelfItemCount: null,
        isDesktopRuntime: false,
        backendOverrideEnabled: false,
      }),
    ).toBe(true);

    expect(
      shouldIncludeSubscriptionInLibrary({
        sourceId: "builtin:reading:local",
        localShelfItemCount: 2,
        isDesktopRuntime: false,
        backendOverrideEnabled: false,
      }),
    ).toBe(true);
  });

  it("keeps empty built-in local sources visible for desktop override", () => {
    expect(
      shouldIncludeSubscriptionInLibrary({
        sourceId: "builtin:reading:local",
        localShelfItemCount: 0,
        isDesktopRuntime: true,
        backendOverrideEnabled: true,
      }),
    ).toBe(true);
  });
});
