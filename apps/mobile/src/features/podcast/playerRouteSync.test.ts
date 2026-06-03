import { describe, expect, it } from "vitest";

import { resolvePodcastPlayerRouteSyncAction } from "./playerRouteSync";

describe("resolvePodcastPlayerRouteSyncAction", () => {
  it("syncs the route to the auto-advanced current episode instead of restarting the stale route episode", () => {
    expect(
      resolvePodcastPlayerRouteSyncAction({
        currentEpisodeId: 43,
        displayEpisodeId: 42,
        hasInitializedRoute: true,
        routeChanged: false,
        routeEpisodeId: 42,
      }),
    ).toBe("replace-route-with-current");
  });

  it("starts the route episode on initial deep link even if another episode is current", () => {
    expect(
      resolvePodcastPlayerRouteSyncAction({
        currentEpisodeId: 43,
        displayEpisodeId: 42,
        hasInitializedRoute: false,
        routeChanged: false,
        routeEpisodeId: 42,
      }),
    ).toBe("start-route-episode");
  });

  it("starts the route episode after explicit route navigation", () => {
    expect(
      resolvePodcastPlayerRouteSyncAction({
        currentEpisodeId: 43,
        displayEpisodeId: 42,
        hasInitializedRoute: true,
        routeChanged: true,
        routeEpisodeId: 42,
      }),
    ).toBe("start-route-episode");
  });
});
