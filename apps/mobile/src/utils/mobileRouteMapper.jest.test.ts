import { mapBackendRouteToMobile } from "./mobileRouteMapper";

describe("mapBackendRouteToMobile under Jest", () => {
  it("maps backend reading source routes to native dynamic reading routes", () => {
    expect(mapBackendRouteToMobile("/reading?source_id=source id")).toBe(
      "/reading/source%20id",
    );
  });

  it("maps stale source discover links to the local Sources tab", () => {
    expect(
      mapBackendRouteToMobile("/sources?tab=discover&source_type=podcast&q=slow"),
    ).toBe("/(tabs)/sources");
  });

  it("maps backend comic routes to native mobile comic routes", () => {
    expect(mapBackendRouteToMobile("/comic")).toBe("/comic");
    expect(mapBackendRouteToMobile("/comic/comic%20id?from=continue")).toBe(
      "/comic/comic%20id?from=continue",
    );
  });

  it("maps backend PDF routes to native mobile PDF routes", () => {
    expect(mapBackendRouteToMobile("/pdf?source=library")).toBe(
      "/(tabs)/sources?source=library",
    );
    expect(mapBackendRouteToMobile("/pdf/pdf%20id?from=continue")).toBe(
      "/pdf/pdf%20id?from=continue",
    );
    expect(mapBackendRouteToMobile("/mobile-pdf/pdf%20id?from=webview")).toBe(
      "/pdf/pdf%20id?from=webview",
    );
  });

  it("keeps unified player backend routes on native dynamic player routes", () => {
    expect(mapBackendRouteToMobile("/player/podcast/episode id")).toBe(
      "/player/podcast/episode%20id",
    );
    expect(mapBackendRouteToMobile("/player/audiobook/book id?mode=casual")).toBe(
      "/player/audiobook/book%20id",
    );
  });

  it("marks podcast continue routes so the player waits for fresh progress", () => {
    expect(mapBackendRouteToMobile("/podcast/feed/7?resume_episode=42")).toBe(
      "/podcast/player?episodeId=42&resume=1",
    );
  });

  it("maps podcast playlist continue routes to the player", () => {
    expect(
      mapBackendRouteToMobile("/podcast/playlist/play queue?resume_episode=42"),
    ).toBe(
      "/podcast/player?episodeId=42&resume=1&sourceType=playlist&sourceId=play+queue",
    );
  });
});
