import { beforeEach, describe, expect, it } from "vitest";

import {
  beginLoginAccountAttempt,
  rollbackLoginAccountAttempt,
} from "./loginAccountPersistence";
import {
  createOrUpdateAccountProfile,
  readAccountRegistry,
  setActiveAccount,
} from "../../auth/accountProfiles";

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

describe("loginAccountPersistence", () => {
  let storage: StorageLike;

  beforeEach(() => {
    storage = createMemoryStorage();
  });

  it("marks newly created account attempt and activates it", () => {
    const attempt = beginLoginAccountAttempt(
      {
        email: "new@test.com",
        backendBaseUrl: "https://new.example.com",
      },
      storage,
    );

    const registry = readAccountRegistry(storage);
    expect(attempt.createdNewAccount).toBe(true);
    expect(registry.activeAccountId).toBe(attempt.accountId);
  });

  it("rollback removes newly created account and restores previous active", () => {
    const existing = createOrUpdateAccountProfile(
      {
        email: "existing@test.com",
        backendBaseUrl: "https://existing.example.com",
      },
      storage,
    );
    setActiveAccount(existing.id, storage);

    const attempt = beginLoginAccountAttempt(
      {
        email: "new@test.com",
        backendBaseUrl: "https://new.example.com",
      },
      storage,
    );

    rollbackLoginAccountAttempt(attempt, storage);

    const registry = readAccountRegistry(storage);
    expect(registry.accounts.map((item) => item.email)).toEqual([
      "existing@test.com",
    ]);
    expect(registry.activeAccountId).toBe(existing.id);
  });

  it("rollback does not remove existing account attempt", () => {
    const existing = createOrUpdateAccountProfile(
      {
        email: "existing@test.com",
        backendBaseUrl: "https://existing.example.com",
      },
      storage,
    );

    const attempt = beginLoginAccountAttempt(
      {
        email: "existing@test.com",
        backendBaseUrl: "https://existing.example.com",
      },
      storage,
    );

    rollbackLoginAccountAttempt(attempt, storage);

    const registry = readAccountRegistry(storage);
    expect(registry.accounts).toHaveLength(1);
    expect(registry.accounts[0]?.id).toBe(existing.id);
  });
});
