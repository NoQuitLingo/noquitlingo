import { describe, expect, it, vi } from "vitest";

import { apiPost } from "./auth";
import { refreshVisualReadingIndex } from "./comic";

vi.mock("./auth", () => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(async () => ({ status: "completed" })),
  apiPut: vi.fn(),
}));

describe("comic api", () => {
  it("refreshes the visual-reading index through the public endpoint", async () => {
    await refreshVisualReadingIndex();

    expect(apiPost).toHaveBeenCalledWith(
      "/api/content/index/refresh?scope=visual-reading&wait=true",
      {},
    );
  });
});
