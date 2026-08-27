import { describe, expect, it } from "vitest";

import {
  activateAccountById,
  getResolvedBackendOriginFromSettings,
  getResolvedBackendOriginFromStorage,
  persistStoredBackendOverrideSettings,
  readStoredBackendOverrideSettings,
  removeAccountById,
} from "./auth";

describe("api/auth multi-account routing", () => {
  it("prefers active account backend over global override settings", () => {
    const storage = {
      getItem: (key: string) => {
        if (key === "auth_account_registry_v1") {
          return JSON.stringify({
            version: 1,
            activeAccountId: "acct-1",
            migratedLegacy: true,
            accounts: [
              {
                id: "acct-1",
                email: "demo@test.com",
                backendBaseUrl: "https://account.example.com",
                status: "active",
                createdAt: "2026-04-08T00:00:00.000Z",
                lastUsedAt: "2026-04-08T00:00:00.000Z",
              },
            ],
            tokensByAccountId: {},
          });
        }

        if (key === "user_settings") {
          return JSON.stringify({
            backendOverrideEnabled: true,
            backendBaseUrl: "https://override.example.com",
          });
        }

        return null;
      },
      setItem: () => {},
      removeItem: () => {},
    };

    expect(getResolvedBackendOriginFromStorage(storage)).toBe(
      "https://account.example.com",
    );
  });

  it("falls back to settings when no active account exists", () => {
    expect(
      getResolvedBackendOriginFromSettings({
        backendOverrideEnabled: true,
        backendBaseUrl: "https://override.example.com/",
      }),
    ).toBe("https://override.example.com");
  });

  it("persists backend routing without replacing unrelated user settings", () => {
    const storageMap = new Map<string, string>([
      ["user_settings", JSON.stringify({ podcastSpeed: 1.25 })],
    ]);
    const storage = {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => storageMap.set(key, value),
      removeItem: (key: string) => storageMap.delete(key),
    };

    persistStoredBackendOverrideSettings(
      {
        backendOverrideEnabled: true,
        backendBaseUrl: "https://self-hosted.example.com",
      },
      storage,
    );

    expect(JSON.parse(storageMap.get("user_settings") || "{}")).toEqual({
      podcastSpeed: 1.25,
      backendOverrideEnabled: true,
      backendBaseUrl: "https://self-hosted.example.com",
    });
    expect(readStoredBackendOverrideSettings(storage)).toEqual({
      backendOverrideEnabled: true,
      backendBaseUrl: "https://self-hosted.example.com",
    });
  });

  it("activates account and returns bound backend origin", () => {
    const storageMap = new Map<string, string>();
    storageMap.set(
      "auth_account_registry_v1",
      JSON.stringify({
        version: 1,
        activeAccountId: "acct-a",
        migratedLegacy: true,
        accounts: [
          {
            id: "acct-a",
            email: "a@test.com",
            backendBaseUrl: "https://a.example.com",
            status: "active",
            createdAt: "2026-04-08T00:00:00.000Z",
            lastUsedAt: "2026-04-08T00:00:00.000Z",
          },
          {
            id: "acct-b",
            email: "b@test.com",
            backendBaseUrl: "https://b.example.com",
            status: "active",
            createdAt: "2026-04-08T00:00:00.000Z",
            lastUsedAt: "2026-04-08T00:00:00.000Z",
          },
        ],
        tokensByAccountId: {
          "acct-b": {
            accessToken: "token-b",
            tokenExpiry: 100,
            refreshToken: "refresh-b",
          },
        },
      }),
    );

    const storage = {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, value);
      },
      removeItem: (key: string) => {
        storageMap.delete(key);
      },
    };

    expect(activateAccountById("acct-b", storage)).toBe(
      "https://b.example.com",
    );
    expect(storageMap.get("access_token")).toBe("token-b");
    expect(storageMap.get("refresh_token")).toBe("refresh-b");
  });

  it("removes active account and clears the active session", () => {
    const storageMap = new Map<string, string>();
    storageMap.set(
      "auth_account_registry_v1",
      JSON.stringify({
        version: 1,
        activeAccountId: "acct-a",
        migratedLegacy: true,
        accounts: [
          {
            id: "acct-a",
            email: "a@test.com",
            backendBaseUrl: "https://a.example.com",
            status: "active",
            createdAt: "2026-04-08T00:00:00.000Z",
            lastUsedAt: "2026-04-08T00:00:00.000Z",
          },
          {
            id: "acct-b",
            email: "b@test.com",
            backendBaseUrl: "https://b.example.com",
            status: "active",
            createdAt: "2026-04-08T00:00:00.000Z",
            lastUsedAt: "2026-04-08T00:00:00.000Z",
          },
        ],
        tokensByAccountId: {
          "acct-a": {
            accessToken: "token-a",
            tokenExpiry: 100,
          },
          "acct-b": {
            accessToken: "token-b",
            tokenExpiry: 200,
          },
        },
      }),
    );

    const storage = {
      getItem: (key: string) => storageMap.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storageMap.set(key, value);
      },
      removeItem: (key: string) => {
        storageMap.delete(key);
      },
    };

    const registry = removeAccountById("acct-a", storage);

    expect(registry.activeAccountId).toBeNull();
    expect(registry.accounts.map((item) => item.id)).toEqual(["acct-b"]);
    expect(storageMap.get("access_token")).toBeUndefined();
    expect(getResolvedBackendOriginFromStorage(storage)).toBe("");
  });
});
