import { describe, expect, it } from "vitest";
import { mapBackendRouteToMobile } from "../../../mobile/src/utils/mobileRouteMapper";

describe("mobileRouteMapper", () => {
  it("maps sources library routes to the unified mobile sources tab", () => {
    expect(mapBackendRouteToMobile("/sources?tab=library")).toBe(
      "/(tabs)/sources?tab=library",
    );
  });

  it("maps sources discover routes to the unified mobile sources tab", () => {
    expect(
      mapBackendRouteToMobile("/sources?tab=discover&source_type=podcast"),
    ).toBe("/(tabs)/sources?tab=discover&source_type=podcast");
  });

  it("maps podcast preview routes with query params", () => {
    expect(
      mapBackendRouteToMobile("/podcast/preview", {
        rss_url: "https://example.com/feed.xml",
      }),
    ).toBe("/podcast/preview?rss_url=https%3A%2F%2Fexample.com%2Ffeed.xml");
  });

  it("marks podcast feed resume routes so the player waits for fresh progress", () => {
    expect(
      mapBackendRouteToMobile("/podcast/feed/12", { resume_episode: 34 }),
    ).toBe("/podcast/player?episodeId=34&resume=1");
  });
});
