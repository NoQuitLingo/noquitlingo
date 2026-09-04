import { describe, expect, it } from "vitest";

import { getPodcastClipPlanScopeKey } from "./podcastClipPlan";

describe("getPodcastClipPlanScopeKey", () => {
  it("uses one stable episode scope across listening visits", () => {
    expect(getPodcastClipPlanScopeKey(42)).toBe("podcast-episode:42");
    expect(getPodcastClipPlanScopeKey("42")).toBe("podcast-episode:42");
  });

  it("rejects invalid episode identities", () => {
    expect(getPodcastClipPlanScopeKey(null)).toBeNull();
    expect(getPodcastClipPlanScopeKey(0)).toBeNull();
    expect(getPodcastClipPlanScopeKey("not-an-episode")).toBeNull();
  });
});
