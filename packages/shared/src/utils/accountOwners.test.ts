import { describe, expect, it } from "vitest";
import { AuthRuntimeChangedError, type TokenStorage } from "@lumoralingo/api";
import { createCacheScope } from "../clientCache/identity";
import {
  beginLoginAccountAttempt,
  createOrUpdateAccountProfile,
  readAccountRegistry,
  removeAccountProfile,
  rollbackLoginAccountAttempt,
  setAccountToken,
} from "./accountRegistry";
import {
  ACCOUNT_OWNERS_STORAGE_KEY,
  resolveVerifiedAccountOwner,
} from "./accountOwners";

function memory() {
  const values = new Map<string, string>();
  const storage: TokenStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
  return { storage, values };
}
const backend = "https://server.test";
const user = { id: "1", email: "learner@test.com" };
async function profile(
  storage: TokenStorage,
  email = user.email,
  server = backend,
) {
  const account = await createOrUpdateAccountProfile(
    { email, backendBaseUrl: server },
    storage,
  );
  await setAccountToken(
    account.id,
    { accessToken: "new-token", tokenExpiry: 100, refreshToken: "new-refresh" },
    storage,
  );
  return account;
}

describe("verified account ownership", () => {
  it("restores the original scope after removal/re-add without changing durable records", async () => {
    const { storage, values } = memory();
    const original = await profile(storage);
    const originalScope = createCacheScope(backend, original.id);
    await resolveVerifiedAccountOwner(storage, originalScope, user, () => true);
    values.set(`downloads:${originalScope}`, "retained files");
    values.set(`pending:${originalScope}`, "unsynced operation");
    await removeAccountProfile(original.id, storage);
    const replacement = await profile(storage, "renamed@test.com");
    const replacementScope = createCacheScope(backend, replacement.id);
    const resolved = await resolveVerifiedAccountOwner(
      storage,
      replacementScope,
      { ...user, email: "renamed@test.com" },
      () => true,
    );
    expect(resolved).toBe(originalScope);
    const registry = await readAccountRegistry(storage);
    expect(registry.activeAccountId).toBe(original.id);
    expect(registry.accounts.map((a) => a.id)).toEqual([original.id]);
    expect(registry.tokensByAccountId[original.id]).toEqual({
      accessToken: "new-token",
      tokenExpiry: 100,
      refreshToken: "new-refresh",
    });
    expect(registry.tokensByAccountId[replacement.id]).toBeUndefined();
    expect(values.get(`downloads:${originalScope}`)).toBe("retained files");
    expect(values.get(`pending:${originalScope}`)).toBe("unsynced operation");
    expect(values.get(ACCOUNT_OWNERS_STORAGE_KEY)).not.toContain("new-token");
    expect(values.get(ACCOUNT_OWNERS_STORAGE_KEY)).not.toContain("new-refresh");
  });

  it("never adopts another user's owner merely because email matches", async () => {
    const { storage } = memory();
    const first = await profile(storage);
    const scope = createCacheScope(backend, first.id);
    await resolveVerifiedAccountOwner(storage, scope, user, () => true);
    // Email was reassigned, but the saved profile still has the original ID.
    const resolved = await resolveVerifiedAccountOwner(
      storage,
      scope,
      { ...user, id: "2" },
      () => true,
    );
    expect(resolved).not.toBe(scope);
    expect((await readAccountRegistry(storage)).activeAccountId).not.toBe(
      first.id,
    );
  });

  it("isolates equal user IDs on different servers", async () => {
    const { storage } = memory();
    const first = await profile(storage);
    await resolveVerifiedAccountOwner(
      storage,
      createCacheScope(backend, first.id),
      user,
      () => true,
    );
    const second = await profile(storage, user.email, "https://other.test");
    const secondScope = createCacheScope("https://other.test", second.id);
    expect(
      await resolveVerifiedAccountOwner(storage, secondScope, user, () => true),
    ).toBe(secondScope);
  });

  it("does not let obsolete verification overwrite a newer account", async () => {
    const { storage, values } = memory();
    const first = await profile(storage);
    let finish!: (value: string | null) => void;
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const guardedStorage: TokenStorage = {
      ...storage,
      getItem: (key) =>
        key === ACCOUNT_OWNERS_STORAGE_KEY
          ? new Promise((resolve) => {
              finish = resolve;
              entered();
            })
          : storage.getItem(key),
    };
    let current = true;
    const work = resolveVerifiedAccountOwner(
      guardedStorage,
      createCacheScope(backend, first.id),
      user,
      () => current,
    );
    await started;
    const newer = await profile(storage, "other@test.com");
    current = false;
    finish(null);
    await expect(work).rejects.toBeInstanceOf(AuthRuntimeChangedError);
    expect((await readAccountRegistry(storage)).activeAccountId).toBe(newer.id);
    expect(values.has(ACCOUNT_OWNERS_STORAGE_KEY)).toBe(false);
  });

  it("does not replace corrupt owner metadata with a new empty catalog", async () => {
    const { storage, values } = memory();
    const account = await profile(storage);
    values.set(ACCOUNT_OWNERS_STORAGE_KEY, "broken");
    await expect(
      resolveVerifiedAccountOwner(
        storage,
        createCacheScope(backend, account.id),
        user,
        () => true,
      ),
    ).rejects.toThrow();
    expect(values.get(ACCOUNT_OWNERS_STORAGE_KEY)).toBe("broken");
  });

  it("keeps a canonicalization commit intact when the temporary login rolls back", async () => {
    const { storage } = memory();
    const original = await profile(storage);
    const originalScope = createCacheScope(backend, original.id);
    await resolveVerifiedAccountOwner(storage, originalScope, user, () => true);
    await removeAccountProfile(original.id, storage);
    const attempt = await beginLoginAccountAttempt(
      { email: user.email, backendBaseUrl: backend },
      storage,
    );
    await setAccountToken(
      attempt.accountId,
      { accessToken: "verified", tokenExpiry: 200 },
      storage,
    );
    await resolveVerifiedAccountOwner(
      storage,
      createCacheScope(backend, attempt.accountId),
      user,
      () => true,
    );
    await rollbackLoginAccountAttempt(attempt, storage);
    expect((await readAccountRegistry(storage)).activeAccountId).toBe(
      original.id,
    );
  });
});
