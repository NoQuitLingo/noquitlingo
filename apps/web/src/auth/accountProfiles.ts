import {
  ACCOUNT_REGISTRY_STORAGE_KEY,
  DEFAULT_ACCOUNT_REGISTRY,
  LEGACY_ACCESS_TOKEN_KEY,
  LEGACY_REFRESH_TOKEN_KEY,
  LEGACY_TOKEN_EXPIRY_KEY,
  clearAccountTokenSync,
  createOrUpdateAccountProfileSync,
  getActiveAccountBackendOriginSync,
  getActiveAccountProfileSync,
  migrateLegacySingleAccountSync,
  normalizeBackendOrigin,
  readAccountRegistrySync,
  removeAccountProfileSync,
  setAccountTokenSync,
  setActiveAccountSync,
  syncLegacyTokenFromActiveAccountSync,
  type AccountProfile,
  type AccountRegistry,
  type AccountStatus,
  type AccountTokenState,
  type SyncAccountStorage,
} from "@lumoralingo/shared/accounts";
import { getRuntimeOrigin } from "../utils/runtimeOrigin";

export {
  ACCOUNT_REGISTRY_STORAGE_KEY,
  DEFAULT_ACCOUNT_REGISTRY,
  LEGACY_ACCESS_TOKEN_KEY,
  LEGACY_REFRESH_TOKEN_KEY,
  LEGACY_TOKEN_EXPIRY_KEY,
};
export type {
  AccountProfile,
  AccountRegistry,
  AccountStatus,
  AccountTokenState,
};

export const USER_SETTINGS_STORAGE_KEY = "user_settings";

type StorageLike = SyncAccountStorage;

type CreateAccountInput = {
  id?: string;
  email: string;
  label?: string;
  backendBaseUrl: string;
  status?: AccountStatus;
};

type LegacySettings = {
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
};

function cloneDefaultRegistry(): AccountRegistry {
  return {
    ...DEFAULT_ACCOUNT_REGISTRY,
    accounts: [],
    tokensByAccountId: {},
  };
}

function getStorage(storage?: StorageLike): StorageLike | null {
  if (storage) {
    return storage;
  }
  if (typeof window === "undefined") {
    return null;
  }
  return window.localStorage;
}

function requireStorage(storage?: StorageLike): StorageLike {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    throw new Error("Storage is unavailable");
  }
  return resolvedStorage;
}

function readJson<T>(storage: StorageLike, key: string): T | null {
  const raw = storage.getItem(key);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

function getDefaultBackendOrigin(): string {
  return getRuntimeOrigin();
}

function resolveLegacyBackendOrigin(storage: StorageLike): string {
  const settings = readJson<LegacySettings>(storage, USER_SETTINGS_STORAGE_KEY);
  if (!settings?.backendOverrideEnabled || !settings.backendBaseUrl?.trim()) {
    return getDefaultBackendOrigin();
  }

  try {
    return normalizeBackendOrigin(settings.backendBaseUrl.trim());
  } catch {
    return getDefaultBackendOrigin();
  }
}

export function readAccountRegistry(storage?: StorageLike): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }
  return readAccountRegistrySync(resolvedStorage);
}

export function createOrUpdateAccountProfile(
  input: CreateAccountInput,
  storage?: StorageLike,
): AccountProfile {
  return createOrUpdateAccountProfileSync(input, requireStorage(storage));
}

export function removeAccountProfile(
  accountId: string,
  storage?: StorageLike,
): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }
  return removeAccountProfileSync(accountId, resolvedStorage);
}

export function setActiveAccount(
  accountId: string,
  storage?: StorageLike,
): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }
  return setActiveAccountSync(accountId, resolvedStorage);
}

export function setAccountToken(
  accountId: string,
  tokenState: AccountTokenState,
  storage?: StorageLike,
): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }
  return setAccountTokenSync(accountId, tokenState, resolvedStorage);
}

export function clearAccountToken(
  accountId: string,
  storage?: StorageLike,
): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }
  return clearAccountTokenSync(accountId, resolvedStorage);
}

export function getActiveAccountProfile(
  storage?: StorageLike,
): AccountProfile | null {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return null;
  }
  return getActiveAccountProfileSync(resolvedStorage);
}

export function getActiveAccountBackendOrigin(storage?: StorageLike): string {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return "";
  }
  return getActiveAccountBackendOriginSync(resolvedStorage);
}

export function syncLegacyTokenFromActiveAccount(storage?: StorageLike): void {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return;
  }
  syncLegacyTokenFromActiveAccountSync(resolvedStorage);
}

export function migrateLegacySingleAccount(
  storage?: StorageLike,
): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }

  return migrateLegacySingleAccountSync(resolvedStorage, {
    defaultBackendOrigin: getDefaultBackendOrigin(),
    resolveLegacyBackendOrigin: () =>
      resolveLegacyBackendOrigin(resolvedStorage),
  });
}
