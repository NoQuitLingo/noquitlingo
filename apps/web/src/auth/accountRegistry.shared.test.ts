import { beforeEach, describe, expect, it } from "vitest";
import type { TokenStorage } from "@lumoralingo/api";
import {
  beginLoginAccountAttempt,
  createAccountAwareTokenStorage,
  createOrUpdateAccountProfile,
  LEGACY_ACCESS_TOKEN_KEY,
  LEGACY_REFRESH_TOKEN_KEY,
  LEGACY_TOKEN_EXPIRY_KEY,
  migrateLegacySingleAccount,
  readAccountRegistry,
  removeAccountProfile,
  rollbackLoginAccountAttempt,
  setActiveAccount,
  setAccountToken,
} from "@lumoralingo/shared";

function createMemoryStorage(): TokenStorage {
  const map = new Map<string, string>();
  return {
    getItem: async (key: string) => map.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: async (key: string) => {
      map.delete(key);
    },
  };
}

describe("shared account registry", () => {
  let storage: TokenStorage;

  beforeEach(() => {
    storage = createMemoryStorage();
  });

  it("stores token state per active account through the account-aware adapter", async () => {
    const first = await createOrUpdateAccountProfile(
      {
        email: "first@test.com",
        backendBaseUrl: "https://first.example.com",
      },
      storage,
    );
    await setAccountToken(
      first.id,
      {
        accessToken: "first-token",
        tokenExpiry: 100,
      },
      storage,
    );

    const second = await createOrUpdateAccountProfile(
      {
        email: "second@test.com",
        backendBaseUrl: "https://second.example.com",
      },
      storage,
    );

    const accountAwareStorage = createAccountAwareTokenStorage(storage);
    await accountAwareStorage.setItem(LEGACY_ACCESS_TOKEN_KEY, "second-token");
    await accountAwareStorage.setItem(LEGACY_TOKEN_EXPIRY_KEY, "250");
    await accountAwareStorage.setItem(LEGACY_REFRESH_TOKEN_KEY, "refresh-b");

    const registry = await readAccountRegistry(storage);
    expect(registry.activeAccountId).toBe(second.id);
    expect(registry.tokensByAccountId[first.id]?.accessToken).toBe(
      "first-token",
    );
    expect(registry.tokensByAccountId[second.id]).toEqual({
      accessToken: "second-token",
      tokenExpiry: 250,
      refreshToken: "refresh-b",
    });
    await expect(
      accountAwareStorage.getItem(LEGACY_ACCESS_TOKEN_KEY),
    ).resolves.toBe("second-token");
  });

  it("rolls back a newly created login attempt to the previous active account", async () => {
    const existing = await createOrUpdateAccountProfile(
      {
        email: "existing@test.com",
        backendBaseUrl: "https://existing.example.com",
      },
      storage,
    );

    const attempt = await beginLoginAccountAttempt(
      {
        email: "new@test.com",
        backendBaseUrl: "https://new.example.com",
      },
      storage,
    );

    await rollbackLoginAccountAttempt(attempt, storage);

    const registry = await readAccountRegistry(storage);
    expect(registry.accounts.map((item) => item.email)).toEqual([
      "existing@test.com",
    ]);
    expect(registry.activeAccountId).toBe(existing.id);
  });

  it("removing the active account leaves no active account", async () => {
    const first = await createOrUpdateAccountProfile(
      {
        email: "first@test.com",
        backendBaseUrl: "https://first.example.com",
      },
      storage,
    );
    const second = await createOrUpdateAccountProfile(
      {
        email: "second@test.com",
        backendBaseUrl: "https://second.example.com",
      },
      storage,
    );
    await setAccountToken(
      first.id,
      {
        accessToken: "first-token",
        tokenExpiry: 100,
      },
      storage,
    );
    await setAccountToken(
      second.id,
      {
        accessToken: "second-token",
        tokenExpiry: 200,
      },
      storage,
    );
    await setActiveAccount(first.id, storage);

    const registry = await removeAccountProfile(first.id, storage);

    expect(registry.activeAccountId).toBeNull();
    expect(registry.accounts.map((item) => item.id)).toEqual([second.id]);
    await expect(storage.getItem(LEGACY_ACCESS_TOKEN_KEY)).resolves.toBeNull();
  });

  it("migrates a legacy single-account token into the account registry", async () => {
    await storage.setItem(LEGACY_ACCESS_TOKEN_KEY, "legacy-token");
    await storage.setItem(LEGACY_TOKEN_EXPIRY_KEY, "999999");
    await storage.setItem(LEGACY_REFRESH_TOKEN_KEY, "legacy-refresh");

    const migrated = await migrateLegacySingleAccount(storage, {
      defaultBackendOrigin: "https://fallback.example.com",
      resolveLegacyBackendOrigin: async () => "https://legacy.example.com/",
    });

    expect(migrated.accounts).toHaveLength(1);
    expect(migrated.accounts[0]?.backendBaseUrl).toBe(
      "https://legacy.example.com",
    );
    expect(migrated.tokensByAccountId[migrated.accounts[0]?.id || ""]).toEqual({
      accessToken: "legacy-token",
      tokenExpiry: 999999,
      refreshToken: "legacy-refresh",
    });
  });
});
