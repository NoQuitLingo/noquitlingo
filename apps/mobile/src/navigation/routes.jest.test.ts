import { mobileRoutes } from "./routes";

describe("mobile route helpers under Jest", () => {
  it("encodes unified player path segments", () => {
    expect(mobileRoutes.unifiedPlayer("podcast", "episode id")).toBe(
      "/player/podcast/episode%20id",
    );
  });
});
