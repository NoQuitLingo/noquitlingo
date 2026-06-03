import { mapBackendRouteToMobile } from "./mobileRouteMapper";

describe("mapBackendRouteToMobile under Jest", () => {
  it("maps backend reading source routes to native dynamic reading routes", () => {
    expect(mapBackendRouteToMobile("/reading?source_id=source id")).toBe(
      "/reading/source%20id",
    );
  });

  it("maps backend comic routes to native mobile comic routes", () => {
    expect(mapBackendRouteToMobile("/comic")).toBe("/comic");
    expect(mapBackendRouteToMobile("/comic/comic%20id?from=continue")).toBe(
      "/comic/comic%20id?from=continue",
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

  it("keeps podcast playlist continue routes on native playlist detail", () => {
    expect(
      mapBackendRouteToMobile("/podcast/playlist/play queue?resume_episode=42"),
    ).toBe("/podcast/playlist/play%20queue?resume_episode=42");
  });
});
