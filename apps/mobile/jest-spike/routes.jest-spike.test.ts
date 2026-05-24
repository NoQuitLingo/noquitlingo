import { mobileRoutes } from "../src/navigation/routes";

describe("Jest spike route helpers", () => {
  it("runs TypeScript helper tests through jest-expo", () => {
    expect(mobileRoutes.unifiedPlayer("podcast", "episode id")).toBe(
      "/player/podcast/episode%20id",
    );
  });
});
