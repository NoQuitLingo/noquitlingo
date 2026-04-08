import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authService } from "@lumoralingo/api";

type MemoryStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

const createMemoryStorage = (): MemoryStorage => {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
};

describe("AuthService refresh token fallback", () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("sends refresh token body when refreshing", async () => {
    const storage = createMemoryStorage();
    storage.setItem("refresh_token", "stored-refresh-token");

    authService.setStorage(storage);
    authService.setBaseUrl("https://api.example.com");

    const fetchMock = vi.fn(async () => {
      return {
        ok: true,
        json: async () => ({
          access_token: "new-access-token",
          refresh_token: "new-refresh-token",
          expires_in: 3600,
        }),
      } as Response;
    });

    global.fetch = fetchMock as typeof fetch;

    await authService.refreshAccessToken();

    const refreshCall = fetchMock.mock.calls.at(0) as
      | [RequestInfo | URL, RequestInit | undefined]
      | undefined;
    expect(refreshCall?.[0]).toBe("https://api.example.com/api/auth/refresh");
    expect(refreshCall?.[1]).toMatchObject({
      method: "POST",
      credentials: "include",
    });
    expect(refreshCall?.[1]?.body).toBe(
      JSON.stringify({ refresh_token: "stored-refresh-token" }),
    );
    expect(storage.getItem("refresh_token")).toBe("new-refresh-token");
  });
});
