import { describe, expect, it } from "vitest";

import { resolvePodcastPlayerRouteSyncAction } from "./playerRouteSync";

describe("resolvePodcastPlayerRouteSyncAction", () => {
  it("leaves an initialized route after the mini-player was closed", () => {
    expect(
      resolvePodcastPlayerRouteSyncAction({
        currentEpisodeId: null,
        displayEpisodeId: 42,
        hasInitializedRoute: true,
        routeChanged: false,
        routeEpisodeId: 42,
      }),
    ).toBe("leave-dismissed-route");
  });

  it.each([false, true])(
    "starts an explicit entry without a current episode (route changed: %s)",
    (routeChanged) => {
      expect(
        resolvePodcastPlayerRouteSyncAction({
          currentEpisodeId: null,
          displayEpisodeId: 42,
          hasInitializedRoute: routeChanged,
          routeChanged,
          routeEpisodeId: 42,
        }),
      ).toBe("start-route-episode");
    },
  );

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
