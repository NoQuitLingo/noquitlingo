import { beforeEach, describe, expect, it, vi } from "vitest";

const { authMock } = vi.hoisted(() => ({
  authMock: {
    apiDelete: vi.fn(),
    apiGet: vi.fn(),
    apiPatch: vi.fn(),
    apiPost: vi.fn(),
    authFetch: vi.fn(),
  },
}));

vi.mock("./auth", () => authMock);

import {
  createWordbook,
  deleteWordbook,
  getActiveWordbookWords,
  getWordbooks,
  importWordsToWordbook,
  parseWordbookFileText,
  setActiveWordbooks,
} from "./userSettings";

describe("userSettings wordbook adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authMock.authFetch.mockResolvedValue(
      new Response(
        JSON.stringify({ book_id: 1, imported_count: 2, total_count: 2 }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
  });

  it("parses wordbook text without splitting phrases", () => {
    expect(parseWordbookFileText("Focus\nfocus, spaced phrase\tReview")).toEqual([
      "focus",
      "spaced phrase",
      "review",
    ]);
  });

  it("routes wordbook reads and mutations to the sidecar API", async () => {
    authMock.apiGet
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce({ words: ["focus"], total: 1 });
    authMock.apiPost.mockResolvedValueOnce({
      item: {
        id: 1,
        name: "Core",
        is_active: false,
        word_count: 0,
        created_at: "2026-07-02T00:00:00.000Z",
        updated_at: "2026-07-02T00:00:00.000Z",
      },
    });
    authMock.apiPatch.mockResolvedValueOnce({ active_book_ids: [1] });
    authMock.apiDelete.mockResolvedValueOnce({ status: "ok", book_id: 1 });

    await getWordbooks();
    await createWordbook("Core");
    await importWordsToWordbook(
      1,
      new File(["Focus\nReview"], "core.txt", { type: "text/plain" }),
    );
    await setActiveWordbooks([1]);
    await getActiveWordbookWords();
    await deleteWordbook(1);

    expect(authMock.apiGet).toHaveBeenCalledWith("/api/settings/wordbooks");
    expect(authMock.apiPost).toHaveBeenCalledWith("/api/settings/wordbooks", {
      name: "Core",
    });
    expect(authMock.authFetch).toHaveBeenCalledWith(
      "/api/settings/wordbooks/1/import",
      expect.objectContaining({
        method: "POST",
        body: expect.any(FormData),
      }),
    );
    expect(authMock.apiPatch).toHaveBeenCalledWith(
      "/api/settings/wordbooks/active",
      { book_ids: [1] },
    );
    expect(authMock.apiGet).toHaveBeenCalledWith(
      "/api/settings/wordbooks/active-words",
    );
    expect(authMock.apiDelete).toHaveBeenCalledWith(
      "/api/settings/wordbooks/1",
    );
  });
});
