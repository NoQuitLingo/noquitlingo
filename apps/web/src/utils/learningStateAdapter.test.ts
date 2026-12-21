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

import { getReviewQueue, setLexicalMastery } from "./learningStateAdapter";

describe("learningStateAdapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the sidecar learning APIs regardless of Local-Only settings", async () => {
    const settings = { desktopRuntimeMode: "local-only" as const };
    getQueue.mockResolvedValueOnce({ items: [], count: 0 });
    masteryMock.mockResolvedValueOnce({
      canonical_text: "focus",
      item_type: "word",
      mastered: true,
    });

    await getReviewQueue(20, settings);
    await setLexicalMastery(
      {
        learning_language: "en",
        item_type: "word",
        text: "focus",
        mastered: true,
      },
      settings,
    );

    expect(getQueue).toHaveBeenCalledWith(20);
    expect(masteryMock).toHaveBeenCalledWith({
      learning_language: "en",
      item_type: "word",
      text: "focus",
      mastered: true,
    });
  });
});
