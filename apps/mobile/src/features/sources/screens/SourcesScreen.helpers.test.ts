import { describe, expect, it, vi } from "vitest";

vi.mock("lucide-react-native", () => ({
  BookOpen: "BookOpen",
  Headphones: "Headphones",
  Radio: "Radio",
}));

import { shouldShowInitialSourcesLoading } from "./SourcesScreen.helpers";

describe("SourcesScreen loading gate", () => {
  it("does not block the library tab on a slow discover request", () => {
    expect(
      shouldShowInitialSourcesLoading({
        activeTab: "library",
        subscriptionsLoading: false,
        downloadsLoading: false,
        discoverLoading: true,
      }),
    ).toBe(false);
  });

  it("keeps the library tab blocked while library data is still loading", () => {
    expect(
      shouldShowInitialSourcesLoading({
        activeTab: "library",
        subscriptionsLoading: true,
        downloadsLoading: false,
        discoverLoading: false,
      }),
    ).toBe(true);
  });

  it("keeps the discover tab blocked while discover data is still loading", () => {
    expect(
      shouldShowInitialSourcesLoading({
        activeTab: "discover",
        subscriptionsLoading: false,
        downloadsLoading: false,
        discoverLoading: true,
      }),
    ).toBe(true);
  });
});
