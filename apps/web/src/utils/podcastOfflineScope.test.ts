import { beforeEach, describe, expect, it } from "vitest";

import {
  buildScopedCacheKey,
  getPodcastOfflineScope,
} from "./podcastOfflineScope";

function createFakeJwt(payload: Record<string, unknown>): string {
  const encoded = btoa(JSON.stringify(payload))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
  return `header.${encoded}.signature`;
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

beforeEach(() => {
  if (typeof globalThis.localStorage === "undefined") {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  }
  localStorage.clear();
});

describe("buildScopedCacheKey", () => {
  it("keeps absolute URL keys cache-compatible", () => {
    const key = buildScopedCacheKey("https://cdn.example.com/audio/1.mp3");
    expect(key).toBe("https://cdn.example.com/audio/1.mp3");
  });

  it("keeps relative API keys cache-compatible", () => {
    const key = buildScopedCacheKey("/api/podcast/episode/20599/download");
    expect(key).toBe("/api/podcast/episode/20599/download");
  });
});

describe("getPodcastOfflineScope", () => {
  it("prefers active account backend/token over legacy settings", () => {
    const activeToken = createFakeJwt({ sub: "prod-user-1" });
    const legacyToken = createFakeJwt({ sub: "legacy-user" });

    localStorage.setItem(
      "auth_account_registry_v1",
      JSON.stringify({
        version: 1,
        activeAccountId: "acct-prod",
        migratedLegacy: true,
        accounts: [
          {
            id: "acct-prod",
            email: "prod@test.com",
            backendBaseUrl: "http://203.0.113.10",
            status: "active",
            createdAt: "2026-04-08T00:00:00.000Z",
            lastUsedAt: "2026-04-08T00:00:00.000Z",
          },
        ],
        tokensByAccountId: {
          "acct-prod": {
            accessToken: activeToken,
            tokenExpiry: 1777777777,
          },
        },
      }),
    );
    localStorage.setItem("access_token", legacyToken);
    localStorage.setItem(
      "user_settings",
      JSON.stringify({
        backendOverrideEnabled: true,
        backendBaseUrl: "http://127.0.0.1:8000",
      }),
    );

    const scope = getPodcastOfflineScope();

    expect(scope.backendOrigin).toBe("http://203.0.113.10");
    expect(scope.userKey).toBe("prod-user-1");
    expect(scope.scopeId).toBe("http://203.0.113.10::prod-user-1");
  });
});
