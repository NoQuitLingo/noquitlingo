import { describe, expect, it, vi } from "vitest";

vi.mock("lucide-react-native", () => ({
  BookOpen: "BookOpen",
  Headphones: "Headphones",
  Radio: "Radio",
}));

import { shouldShowInitialSourcesLoading } from "./SourcesScreen.helpers";

describe("SourcesScreen loading gate", () => {
  it("does not depend on removed source catalog loading", () => {
    expect(
      shouldShowInitialSourcesLoading({
        subscriptionsLoading: false,
        downloadsLoading: false,
      }),
    ).toBe(false);
  });

  it("keeps the library tab blocked while library data is still loading", () => {
    expect(
      shouldShowInitialSourcesLoading({
        subscriptionsLoading: true,
        downloadsLoading: false,
      }),
    ).toBe(true);
  });
});
