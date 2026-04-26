import { describe, expect, it, vi } from "vitest";

vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value || undefined,
  safeTitle: (value?: string, fallback = "Untitled") => value || fallback,
}));

import { mobileNavQueryKeys } from "./queries";

describe("mobile nav query keys", () => {
  it("separates dashboard data by account scope", () => {
    expect(mobileNavQueryKeys.dashboard("account-a")).toEqual([
      "mobile-nav",
      "account-a",
      "dashboard",
    ]);
    expect(mobileNavQueryKeys.dashboard("account-a")).not.toEqual(
      mobileNavQueryKeys.dashboard("account-b"),
    );
  });

  it("separates discover rail data by account scope", () => {
    expect(mobileNavQueryKeys.discoverRail("account-a", true)).toEqual([
      "mobile-nav",
      "account-a",
      "discover-rail",
      true,
    ]);
    expect(mobileNavQueryKeys.discoverRail("account-a", true)).not.toEqual(
      mobileNavQueryKeys.discoverRail("account-b", true),
    );
  });
});
