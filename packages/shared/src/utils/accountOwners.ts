import {
  AuthRuntimeChangedError,
  type TokenStorage,
  type UserProfile,
} from "@lumoralingo/api";
import { createCacheScope } from "../clientCache/identity";
import {
  ACCOUNT_REGISTRY_STORAGE_KEY,
  createAccountId,
  readAccountRegistry,
  syncLegacyTokenFromActiveAccount,
} from "./accountRegistry";

/** Identity only. This is neither credentials nor permission to read local data. */
export const ACCOUNT_OWNERS_STORAGE_KEY = "auth_account_owners_v1";
export interface AccountOwner {
  backendBaseUrl: string;
  subject: string;
  profileId: string;
  email: string;
  createdAt: string;
}
type OwnerCatalog = { version: 1; owners: AccountOwner[] };
const writes = new WeakMap<TokenStorage, Promise<unknown>>();

function readCatalog(raw: string | null): OwnerCatalog {
  if (!raw) return { version: 1, owners: [] };
  const value = JSON.parse(raw) as OwnerCatalog;
  if (value.version !== 1 || !Array.isArray(value.owners))
    throw new Error("Account ownership metadata unavailable");
  const owners = value.owners.map((owner) => {
    if (
      !owner ||
      typeof owner.subject !== "string" ||
      !owner.subject ||
      typeof owner.profileId !== "string" ||
      !owner.profileId ||
      typeof owner.email !== "string" ||
      typeof owner.createdAt !== "string" ||
      typeof owner.backendBaseUrl !== "string" ||
      JSON.parse(createCacheScope(owner.backendBaseUrl, owner.subject))[0] !==
        owner.backendBaseUrl
    )
      throw new Error("Account ownership metadata unavailable");
    return {
      backendBaseUrl: owner.backendBaseUrl,
      subject: owner.subject,
      profileId: owner.profileId,
      email: owner.email,
      createdAt: owner.createdAt,
    };
  });
  const identities = new Set<string>();
  const profiles = new Set<string>();
  for (const owner of owners) {
    const identity = createCacheScope(owner.backendBaseUrl, owner.subject);
    const profile = createCacheScope(owner.backendBaseUrl, owner.profileId);
    if (identities.has(identity) || profiles.has(profile))
      throw new Error("Conflicting account ownership metadata");
    identities.add(identity);
    profiles.add(profile);
  }
  return { version: 1, owners };
}

/** Identity hint for reauthentication, never a credential or an admission. */
export function readAccountOwnerSubject(
  scope: string,
  storage: Pick<Storage, "getItem">,
): string | null {
  try {
    const catalog = readCatalog(storage.getItem(ACCOUNT_OWNERS_STORAGE_KEY));
    return (
      catalog.owners.find(
        (owner) =>
          createCacheScope(owner.backendBaseUrl, owner.profileId) === scope,
      )?.subject ?? null
    );
  } catch {
    return null;
  }
}

/** Called only with /auth/me's verified user, BEFORE any session admission.
 * Reuse existing scopes: no file, bookmark, journal or operation-ID migration.
 * Serialize owner writes, capture identity before waits, and never adopt by email.
 */
export function resolveVerifiedAccountOwner(
  storage: TokenStorage,
  scope: string,
  user: Pick<UserProfile, "id" | "email">,
  isCurrent: () => boolean,
): Promise<string> {
  const previous = writes.get(storage) ?? Promise.resolve();
  const work = previous
    .catch(() => undefined)
    .then(async () => {
      const check = () => {
        if (!isCurrent()) throw new AuthRuntimeChangedError();
      };
      check();
      const identity = JSON.parse(scope) as [string, string];
      const [backend, profileId] = identity;
      if (createCacheScope(backend, profileId) !== scope || !user.id)
        throw new Error("Invalid account ownership identity");
      const catalog = readCatalog(
        await storage.getItem(ACCOUNT_OWNERS_STORAGE_KEY),
      );
      check();
      // Re-read immediately before the guarded registry rewrite; another account
      // selection must not be overwritten by the initiating verification.
      const registry = await readAccountRegistry(storage);
      check();
      const profile = registry.accounts.find((item) => item.id === profileId);
      if (
        registry.activeAccountId !== profileId ||
        !profile ||
        createCacheScope(profile.backendBaseUrl, profile.id) !== scope
      )
        throw new AuthRuntimeChangedError();

      let owner = catalog.owners.find(
        (item) => item.backendBaseUrl === backend && item.subject === user.id,
      );
      if (!owner) {
        // The same email may later belong to a different server user. Preserve
        // the original owner's scope and give the new principal a fresh identity.
        const occupied = catalog.owners.some(
          (item) =>
            item.backendBaseUrl === backend && item.profileId === profileId,
        );
        owner = {
          backendBaseUrl: backend,
          subject: user.id,
          profileId: occupied ? createAccountId() : profileId,
          email: user.email,
          createdAt: profile.createdAt,
        };
        catalog.owners.push(owner);
        check();
        await storage.setItem(
          ACCOUNT_OWNERS_STORAGE_KEY,
          JSON.stringify(catalog),
        );
        check();
      }

      const resolvedScope = createCacheScope(backend, owner.profileId);
      if (resolvedScope === scope) return scope;
      const existing = registry.accounts.find(
        (item) => item.id === owner.profileId,
      );
      if (existing && existing.backendBaseUrl !== profile.backendBaseUrl)
        throw new Error("Conflicting account ownership metadata");
      const tokens = registry.tokensByAccountId[profileId];
      if (!tokens?.accessToken) throw new AuthRuntimeChangedError();

      // One registry publication transfers all credentials and selection together.
      // The temporary scope was never admitted; all durable scopes remain intact.
      registry.accounts = registry.accounts.filter(
        (item) => item.id !== profileId && item.id !== owner!.profileId,
      );
      registry.accounts.push({
        ...profile,
        id: owner.profileId,
        email: user.email,
        createdAt: owner.createdAt,
        lastUsedAt: new Date().toISOString(),
      });
      registry.activeAccountId = owner.profileId;
      registry.tokensByAccountId[owner.profileId] = tokens;
      delete registry.tokensByAccountId[profileId];
      check();
      await storage.setItem(
        ACCOUNT_REGISTRY_STORAGE_KEY,
        JSON.stringify(registry),
      );
      check();
      await syncLegacyTokenFromActiveAccount(storage);
      check();
      return resolvedScope;
    });
  writes.set(storage, work);
  void work
    .finally(() => {
      if (writes.get(storage) === work) writes.delete(storage);
    })
    .catch(() => undefined);
  return work;
}

/** Erasure runs after captured-scope work has retired. Use the same serialization
 * as verification so an old owner write cannot restore erased email metadata. */
export function forgetVerifiedAccountOwner(
  storage: TokenStorage,
  scope: string,
  subject: string,
): Promise<void> {
  const previous = writes.get(storage) ?? Promise.resolve();
  const work = previous
    .catch(() => undefined)
    .then(async () => {
      const [backend, profileId] = JSON.parse(scope) as [string, string];
      const catalog = readCatalog(
        await storage.getItem(ACCOUNT_OWNERS_STORAGE_KEY),
      );
      const row = catalog.owners.find(
        (owner) =>
          owner.backendBaseUrl === backend && owner.profileId === profileId,
      );
      if (row && row.subject !== subject)
        throw new Error("Account ownership changed");
      catalog.owners = catalog.owners.filter(
        (owner) =>
          !(owner.backendBaseUrl === backend && owner.subject === subject),
      );
      await storage.setItem(
        ACCOUNT_OWNERS_STORAGE_KEY,
        JSON.stringify(catalog),
      );
    });
  writes.set(storage, work);
  void work
    .finally(() => {
      if (writes.get(storage) === work) writes.delete(storage);
    })
    .catch(() => undefined);
  return work;
}
