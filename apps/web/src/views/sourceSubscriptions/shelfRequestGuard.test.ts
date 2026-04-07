import { describe, expect, it } from "vitest";

import { shouldApplyShelfResponse } from "./shelfRequestGuard";

describe("shouldApplyShelfResponse", () => {
  it("accepts only the latest response for current active subscription", () => {
    expect(
      shouldApplyShelfResponse({
        requestVersion: 3,
        latestRequestVersion: 3,
        requestSubscriptionId: 10,
        activeSubscriptionId: 10,
      }),
    ).toBe(true);

    expect(
      shouldApplyShelfResponse({
        requestVersion: 2,
        latestRequestVersion: 3,
        requestSubscriptionId: 10,
        activeSubscriptionId: 10,
      }),
    ).toBe(false);

    expect(
      shouldApplyShelfResponse({
        requestVersion: 3,
        latestRequestVersion: 3,
        requestSubscriptionId: 10,
        activeSubscriptionId: 11,
      }),
    ).toBe(false);
  });
});
