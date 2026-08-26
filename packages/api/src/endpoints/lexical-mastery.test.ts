import { describe, expect, it, vi } from "vitest";

const { apiPutMock } = vi.hoisted(() => ({ apiPutMock: vi.fn() }));

vi.mock("../auth", () => ({ apiPut: apiPutMock }));

import { lexicalMasteryApi } from "./lexical-mastery";

describe("lexicalMasteryApi", () => {
  it("sends only text and the explicit mastery boolean", async () => {
    apiPutMock.mockResolvedValueOnce({
      canonical_text: "figure out",
      item_type: "phrase",
      mastered: true,
    });

    await expect(
      lexicalMasteryApi.set({ text: "Figure Out", mastered: true }),
    ).resolves.toEqual({
      canonical_text: "figure out",
      item_type: "phrase",
      mastered: true,
    });
    expect(apiPutMock).toHaveBeenCalledWith("/api/vocabulary/mastery", {
      text: "Figure Out",
      mastered: true,
    });
  });
});
