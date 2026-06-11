import { beforeEach, describe, expect, it } from "vitest";

import {
  DEFAULT_ACCOUNT_REGISTRY,
  createOrUpdateAccountProfile,
  migrateLegacySingleAccount,
  readAccountRegistry,
  removeAccountProfile,
  setActiveAccount,
  setAccountToken,
} from "./accountProfiles";

type StorageLike = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

function createMemoryStorage(): StorageLike {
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
}

describe("accountProfiles", () => {
  let storage: StorageLike;

  beforeEach(() => {
    storage = createMemoryStorage();
  });

  it("creates account profile with normalized backend origin", () => {
    const profile = createOrUpdateAccountProfile(
      {
        email: "user@test.com",
        backendBaseUrl: "https://demo.example.com/",
      },
      storage,
    );

    const registry = readAccountRegistry(storage);
    expect(profile.backendBaseUrl).toBe("https://demo.example.com");
    expect(registry.accounts).toHaveLength(1);
    expect(registry.activeAccountId).toBe(profile.id);
  });

  it("stores token by account id and switches active account", () => {
    const first = createOrUpdateAccountProfile(
      {
        email: "first@test.com",
        backendBaseUrl: "http://127.0.0.1:8000",
      },
      storage,
    );
    const second = createOrUpdateAccountProfile(
      {
        email: "second@test.com",
        backendBaseUrl: "https://api.example.com",
      },
      storage,
    );

    setAccountToken(
      second.id,
      {
        accessToken: "token-b",
        tokenExpiry: 123456,
      },
      storage,
    );
    setActiveAccount(first.id, storage);

    const registry = readAccountRegistry(storage);
    expect(registry.activeAccountId).toBe(first.id);
    expect(registry.tokensByAccountId[second.id]?.accessToken).toBe("token-b");
  });

  it("removing the active account leaves no active account", () => {
    const first = createOrUpdateAccountProfile(
      {
        email: "first@test.com",
        backendBaseUrl: "http://127.0.0.1:8000",
      },
      storage,
    );
    const second = createOrUpdateAccountProfile(
      {
        email: "second@test.com",
        backendBaseUrl: "https://api.example.com",
      },
      storage,
    );
    setAccountToken(
      first.id,
      {
        accessToken: "token-a",
        tokenExpiry: 123,
      },
      storage,
    );
    setAccountToken(
      second.id,
      {
        accessToken: "token-b",
        tokenExpiry: 456,
      },
      storage,
    );
    setActiveAccount(first.id, storage);

    const registry = removeAccountProfile(first.id, storage);

    expect(registry.activeAccountId).toBeNull();
    expect(registry.accounts.map((item) => item.id)).toEqual([second.id]);
    expect(storage.getItem("access_token")).toBeNull();
  });

  it("migrates legacy token/settings once", () => {
    storage.setItem("access_token", "legacy-token");
    storage.setItem("token_expiry", "999999");
    storage.setItem(
      "user_settings",
      JSON.stringify({
        backendOverrideEnabled: true,
        backendBaseUrl: "https://legacy.example.com/",
      }),
    );

    const migrated = migrateLegacySingleAccount(storage);
    const migratedAgain = migrateLegacySingleAccount(storage);

    expect(migrated.accounts).toHaveLength(1);
    expect(migrated.accounts[0]?.backendBaseUrl).toBe(
      "https://legacy.example.com",
    );
    expect(migratedAgain.accounts).toHaveLength(1);
    expect(
      migratedAgain.tokensByAccountId[migrated.accounts[0]?.id || ""],
    ).toEqual({
      accessToken: "legacy-token",
      tokenExpiry: 999999,
    });
  });

  it("returns default registry for corrupted storage", () => {
    storage.setItem("auth_account_registry_v1", "not-json");
    expect(readAccountRegistry(storage)).toEqual(DEFAULT_ACCOUNT_REGISTRY);
  });
});
