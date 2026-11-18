import { afterEach, describe, expect, it, vi } from "vitest";
import { authService, AuthRuntimeChangedError } from "@lumoralingo/api";
import { createCacheScope } from "@lumoralingo/shared/client-cache";
import { getWebClientCache } from "../lib/webClientCache";
import { createOrUpdateAccountProfile } from "../auth/accountProfiles";

vi.mock("../lib/webClientCache", async () => {
  const { ClientReadCache, createMemoryCacheStorage } =
    await import("@lumoralingo/shared/client-cache");
  const cache = new ClientReadCache(createMemoryCacheStorage());
  return { getWebClientCache: () => cache };
});

import {
  activateAccountById,
  getResolvedBackendOriginFromSettings,
  getResolvedBackendOriginFromStorage,
  persistStoredBackendOverrideSettings,
  readStoredBackendOverrideSettings,
  removeAccountById,
  getAuthSessionScope,
  initializeAuthBaseUrlFromStorage,
  subscribeAuthSessionScope,
} from "./auth";

afterEach(() => {
  vi.unstubAllGlobals();
  authService.setSessionScope(null);
  getWebClientCache().setScope(null);
});

describe("api/auth multi-account routing", () => {
  it("reconnects a removed production login to its verified original owner before admission", async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
    const backendBaseUrl = "https://production.test";
    const user = {
      id: "1",
      email: "learner@test.com",
      username: null,
      avatar_url: null,
      role: "user",
      is_active: true,
      created_at: "2026-01-01T00:00:00Z",
    };
    const token = `fixture.${btoa(JSON.stringify({ sub: user.id }))}.signature`;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify(user), { status: 200 })),
    );
    const original = createOrUpdateAccountProfile(
      { email: user.email, backendBaseUrl },
      storage,
    );
    activateAccountById(original.id, storage);
    await authService.setAccessToken(token, 3600, "fixture-refresh");
    await authService.getCurrentUser();
    const originalScope = createCacheScope(backendBaseUrl, original.id);
    values.set(`podcast-downloads:${originalScope}`, "retained-audio");
    removeAccountById(original.id, storage);
    const replacement = createOrUpdateAccountProfile(
      { email: user.email, backendBaseUrl },
      storage,
    );
    expect(replacement.id).not.toBe(original.id);
    activateAccountById(replacement.id, storage);
    await authService.setAccessToken(token, 3600, "new-fixture-refresh");
    const changed = vi.fn();
    const unsubscribe = subscribeAuthSessionScope(changed);
    try {
      const ticket = await authService.getCurrentUserWithAdmission();
      expect(ticket.scope).toBe(originalScope);
      expect(ticket.reboundFrom).toBe(
        createCacheScope(backendBaseUrl, replacement.id),
      );
      expect(ticket.isCurrent()).toBe(true);
      expect(ticket.user).toEqual(user);
      expect(changed).toHaveBeenCalledOnce();
      expect(getAuthSessionScope()).toBe(originalScope);
      expect(getWebClientCache().getScope()).toBeNull();
      expect(values.get(`podcast-downloads:${originalScope}`)).toBe(
        "retained-audio",
      );
      const registry = JSON.parse(values.get("auth_account_registry_v1")!);
      expect(registry.activeAccountId).toBe(original.id);
      expect(registry.tokensByAccountId[original.id].refreshToken).toBe(
        "new-fixture-refresh",
      );
      expect(registry.tokensByAccountId[replacement.id]).toBeUndefined();
    } finally {
      unsubscribe();
    }
  });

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

  it("cancels old auth before switching accounts on one supported backend origin", async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
    const first = createOrUpdateAccountProfile(
      { email: "a@test.com", backendBaseUrl: "https://same.test" },
      storage,
    );
    const second = createOrUpdateAccountProfile(
      { email: "b@test.com", backendBaseUrl: "https://same.test" },
      storage,
    );
    activateAccountById(first.id, storage);
    const firstScope = createCacheScope("https://same.test", first.id);
    expect(getAuthSessionScope()).toBe(firstScope);
    getWebClientCache().setScope(firstScope);
    let finish!: (response: Response) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        entered();
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }),
    );
    const pending = expect(
      authService.login("a@test.com", "test-only"),
    ).rejects.toBeInstanceOf(AuthRuntimeChangedError);
    await started;
    activateAccountById(second.id, storage);
    expect(getWebClientCache().getScope()).toBeNull();
    expect(getAuthSessionScope()).toBe(
      createCacheScope("https://same.test", second.id),
    );
    finish(
      new Response(
        JSON.stringify({ access_token: "stale-token", expires_in: 900 }),
        { status: 200 },
      ),
    );
    await pending;
    expect(await authService.getAccessToken()).toBeNull();
  });

  it("does not cancel an in-flight session check when identical routing is initialized again", async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
    const account = createOrUpdateAccountProfile(
      { email: "a@test.com", backendBaseUrl: "https://same.test" },
      storage,
    );
    activateAccountById(account.id, storage);
    let finish!: (response: Response) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        entered();
        return new Promise<Response>((resolve) => {
          finish = resolve;
        });
      }),
    );
    const pending = authService.authFetch("/api/content/continue");
    await started;
    initializeAuthBaseUrlFromStorage(storage);
    finish(new Response(null, { status: 204 }));
    expect((await pending).status).toBe(204);
  });

  it("removes only the selected account's session snapshot and preserves explicit downloads/outboxes", async () => {
    const values = new Map<string, string>();
    const storage = {
      getItem: (key: string) => values.get(key) ?? null,
      setItem: (key: string, value: string) => {
        values.set(key, value);
      },
      removeItem: (key: string) => {
        values.delete(key);
      },
    };
    const first = createOrUpdateAccountProfile(
      { email: "a@test.com", backendBaseUrl: "https://same.test" },
      storage,
    );
    const second = createOrUpdateAccountProfile(
      { email: "b@test.com", backendBaseUrl: "https://same.test" },
      storage,
    );
    activateAccountById(second.id, storage);
    const firstKey = `auth_session_snapshot_v1:${encodeURIComponent(createCacheScope("https://same.test", first.id))}`;
    const secondKey = `auth_session_snapshot_v1:${encodeURIComponent(createCacheScope("https://same.test", second.id))}`;
    values.set(firstKey, "first-session");
    values.set(secondKey, "second-session");
    values.set("podcast_downloads", "explicit-download");
    values.set("analytics_outbox", "pending-events");
    removeAccountById(first.id, storage);
    await vi.waitFor(() => expect(values.has(firstKey)).toBe(false));
    expect(values.get(secondKey)).toBe("second-session");
    expect(values.get("podcast_downloads")).toBe("explicit-download");
    expect(values.get("analytics_outbox")).toBe("pending-events");
    expect(getAuthSessionScope()).toBe(
      createCacheScope("https://same.test", second.id),
    );
  });
});
