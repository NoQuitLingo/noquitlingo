import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(async () => ({ status: "completed" })),
  contentProgressApi: {
    getProgress: vi.fn(),
  },
}));

vi.mock("@lumoralingo/api", () => apiMocks);

import { refreshVisualReadingIndex } from "./comicApi";

describe("mobile comic api", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("refreshes the visual-reading index through the public endpoint", async () => {
    await refreshVisualReadingIndex();

    expect(apiMocks.apiPost).toHaveBeenCalledWith(
      "/api/content/index/refresh?scope=visual-reading&wait=true",
      {},
    );
  });
});
