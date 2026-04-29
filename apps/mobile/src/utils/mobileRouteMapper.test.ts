import { describe, expect, it } from "vitest";

import { mapBackendRouteToMobile } from "./mobileRouteMapper";

describe("mapBackendRouteToMobile", () => {
  it("marks podcast continue routes so the player waits for fresh progress", () => {
    expect(mapBackendRouteToMobile("/podcast/feed/7?resume_episode=42")).toBe(
      "/podcast/player?episodeId=42&resume=1",
    );
  });
});
