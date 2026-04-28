import { describe, expect, it } from "vitest";

import { getNavShelfCoverHydrationTargets } from "./shelfCoverHydration";

describe("getNavShelfCoverHydrationTargets", () => {
  it("does not hydrate remote reading shelf covers on the nav dashboard", () => {
    const targets = getNavShelfCoverHydrationTargets([
      {
        subscription_id: 6,
        source_type: "reading",
        source_id: "awesome-english-ebooks-02_new_yorker",
      },
    ]);

    expect(targets).toEqual([]);
  });
});
