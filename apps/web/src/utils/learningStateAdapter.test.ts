import { beforeEach, describe, expect, it, vi } from "vitest";

const { authMock, masteryMock, getQueue } = vi.hoisted(() => ({
  masteryMock: vi.fn(),
  getQueue: vi.fn(),
  authMock: {
    apiDelete: vi.fn(),
    apiGet: vi.fn(),
  },
}));

vi.mock("../api/auth", () => authMock);
vi.mock("../api/client", () => ({ setLexicalMastery: masteryMock }));
vi.mock("@lumoralingo/api", () => ({ reviewApi: { getQueue } }));

import {
  getReviewQueue,
  getUnfamiliarItems,
  setLexicalMastery,
} from "./learningStateAdapter";

describe("learningStateAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the sidecar learning APIs regardless of Local-Only settings", async () => {
    const settings = { desktopRuntimeMode: "local-only" as const };
    authMock.apiGet.mockResolvedValueOnce({
      items: [],
      total: 0,
      limit: 10,
      offset: 0,
    });
    getQueue.mockResolvedValueOnce({ items: [], count: 0 });
    masteryMock.mockResolvedValueOnce({
      canonical_text: "focus",
      item_type: "word",
      mastered: true,
    });

    await getUnfamiliarItems("all", "recent", 10, 0, "focus", settings);
    await getReviewQueue(20, settings);
    await setLexicalMastery({ text: "focus", mastered: true }, settings);

    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/vocabulary/unfamiliar-items?item_type=all&sort=recent&limit=10&offset=0&q=focus",
    );
    expect(getQueue).toHaveBeenCalledWith(20);
    expect(masteryMock).toHaveBeenCalledWith({
      text: "focus",
      mastered: true,
    });
  });
});
