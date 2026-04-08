import { normalizeBackendOrigin } from "@lumoralingo/shared";

export const ACCOUNT_REGISTRY_STORAGE_KEY = "auth_account_registry_v1";
export const LEGACY_ACCESS_TOKEN_KEY = "access_token";
export const LEGACY_TOKEN_EXPIRY_KEY = "token_expiry";
export const LEGACY_REFRESH_TOKEN_KEY = "refresh_token";
export const USER_SETTINGS_STORAGE_KEY = "user_settings";

export type AccountStatus = "active" | "reauth_required" | "unreachable";

export interface AccountProfile {
  id: string;
  email: string;
  label?: string;
  backendBaseUrl: string;
  status: AccountStatus;
  createdAt: string;
  lastUsedAt: string;
}

export interface AccountTokenState {
  accessToken: string;
  tokenExpiry: number;
  refreshToken?: string;
}

export interface AccountRegistry {
  version: 1;
  activeAccountId: string | null;
  accounts: AccountProfile[];
  tokensByAccountId: Record<string, AccountTokenState>;
  migratedLegacy: boolean;
}

type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

type CreateAccountInput = {
  id?: string;
  email: string;
  label?: string;
  backendBaseUrl: string;
  status?: AccountStatus;
};

const DEFAULT_NOW_ISO = "1970-01-01T00:00:00.000Z";

export const DEFAULT_ACCOUNT_REGISTRY: AccountRegistry = {
  version: 1,
  activeAccountId: null,
  accounts: [],
  tokensByAccountId: {},
  migratedLegacy: false,
};

function cloneDefaultRegistry(): AccountRegistry {
  return {
    ...DEFAULT_ACCOUNT_REGISTRY,
    accounts: [],
    tokensByAccountId: {},
  };
}

function getDefaultBackendOrigin(): string {
  const origin =
    typeof window !== "undefined" && typeof window.location?.origin === "string"
      ? window.location.origin
      : "http://localhost";
  try {
    return normalizeBackendOrigin(origin);
  } catch {
    return "http://localhost";
  }
}

function nowIso(): string {
  const value = new Date().toISOString();
  return value || DEFAULT_NOW_ISO;
}

function createAccountId(): string {
  const random = Math.random().toString(36).slice(2, 10);
  return `acct_${Date.now().toString(36)}_${random}`;
}

function normalizeBackend(baseUrl: string): string {
  return normalizeBackendOrigin(baseUrl);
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

function writeRegistry(registry: AccountRegistry, storage: StorageLike): void {
  storage.setItem(ACCOUNT_REGISTRY_STORAGE_KEY, JSON.stringify(registry));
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

export function readAccountRegistry(storage?: StorageLike): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }

  const parsed = readJson<Partial<AccountRegistry>>(
    resolvedStorage,
    ACCOUNT_REGISTRY_STORAGE_KEY,
  );

  if (!parsed || typeof parsed !== "object") {
    return cloneDefaultRegistry();
  }

  if (
    !Array.isArray(parsed.accounts) ||
    typeof parsed.tokensByAccountId !== "object"
  ) {
    return cloneDefaultRegistry();
  }

  const accounts: AccountProfile[] = parsed.accounts
    .filter((item): item is AccountProfile => {
      return (
        typeof item?.id === "string" &&
        typeof item?.email === "string" &&
        typeof item?.backendBaseUrl === "string"
      );
    })
    .map((item) => ({
      id: item.id,
      email: item.email,
      label: item.label,
      backendBaseUrl: item.backendBaseUrl,
      status: item.status || "active",
      createdAt: item.createdAt || DEFAULT_NOW_ISO,
      lastUsedAt: item.lastUsedAt || item.createdAt || DEFAULT_NOW_ISO,
    }));

  const tokensByAccountId: Record<string, AccountTokenState> = {};
  for (const [accountId, tokenState] of Object.entries(
    parsed.tokensByAccountId || {},
  )) {
    if (
      !tokenState ||
      typeof tokenState !== "object" ||
      typeof (tokenState as AccountTokenState).accessToken !== "string" ||
      typeof (tokenState as AccountTokenState).tokenExpiry !== "number"
    ) {
      continue;
    }
    tokensByAccountId[accountId] = {
      accessToken: (tokenState as AccountTokenState).accessToken,
      tokenExpiry: (tokenState as AccountTokenState).tokenExpiry,
      refreshToken:
        typeof (tokenState as AccountTokenState).refreshToken === "string"
          ? (tokenState as AccountTokenState).refreshToken
          : undefined,
    };
  }

  return {
    version: 1,
    activeAccountId:
      typeof parsed.activeAccountId === "string"
        ? parsed.activeAccountId
        : null,
    accounts,
    tokensByAccountId,
    migratedLegacy: Boolean(parsed.migratedLegacy),
  };
}

export function createOrUpdateAccountProfile(
  input: CreateAccountInput,
  storage?: StorageLike,
): AccountProfile {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    throw new Error("Storage is unavailable");
  }

  const backendBaseUrl = normalizeBackend(input.backendBaseUrl);
  const registry = readAccountRegistry(resolvedStorage);
  const timestamp = nowIso();

  const existingIndex = registry.accounts.findIndex((item) => {
    if (input.id && item.id === input.id) {
      return true;
    }
    return (
      item.email.toLowerCase() === input.email.toLowerCase() &&
      item.backendBaseUrl === backendBaseUrl
    );
  });

  const nextProfile: AccountProfile = {
    id:
      existingIndex >= 0
        ? registry.accounts[existingIndex].id
        : input.id || createAccountId(),
    email: input.email,
    label: input.label,
    backendBaseUrl,
    status: input.status || "active",
    createdAt:
      existingIndex >= 0
        ? registry.accounts[existingIndex].createdAt || timestamp
        : timestamp,
    lastUsedAt: timestamp,
  };

  if (existingIndex >= 0) {
    registry.accounts[existingIndex] = nextProfile;
  } else {
    registry.accounts.push(nextProfile);
  }

  registry.activeAccountId = nextProfile.id;
  writeRegistry(registry, resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);

  return nextProfile;
}

export function removeAccountProfile(
  accountId: string,
  storage?: StorageLike,
): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }

  const registry = readAccountRegistry(resolvedStorage);
  registry.accounts = registry.accounts.filter((item) => item.id !== accountId);
  delete registry.tokensByAccountId[accountId];

  if (registry.activeAccountId === accountId) {
    registry.activeAccountId = registry.accounts[0]?.id || null;
  }

  writeRegistry(registry, resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);
  return registry;
}

export function setActiveAccount(
  accountId: string,
  storage?: StorageLike,
): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }

  const registry = readAccountRegistry(resolvedStorage);
  const account = registry.accounts.find((item) => item.id === accountId);
  if (!account) {
    return registry;
  }

  account.lastUsedAt = nowIso();
  registry.activeAccountId = accountId;
  writeRegistry(registry, resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);
  return registry;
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

  const registry = readAccountRegistry(resolvedStorage);
  registry.tokensByAccountId[accountId] = {
    accessToken: tokenState.accessToken,
    tokenExpiry: tokenState.tokenExpiry,
    refreshToken: tokenState.refreshToken,
  };
  writeRegistry(registry, resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);
  return registry;
}

export function clearAccountToken(
  accountId: string,
  storage?: StorageLike,
): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }

  const registry = readAccountRegistry(resolvedStorage);
  delete registry.tokensByAccountId[accountId];
  writeRegistry(registry, resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);
  return registry;
}

export function getActiveAccountProfile(
  storage?: StorageLike,
): AccountProfile | null {
  const registry = readAccountRegistry(storage);
  if (!registry.activeAccountId) {
    return null;
  }
  return (
    registry.accounts.find((item) => item.id === registry.activeAccountId) ||
    null
  );
}

export function getActiveAccountBackendOrigin(storage?: StorageLike): string {
  const active = getActiveAccountProfile(storage);
  return active?.backendBaseUrl || "";
}

export function syncLegacyTokenFromActiveAccount(storage?: StorageLike): void {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return;
  }

  const registry = readAccountRegistry(resolvedStorage);
  if (!registry.activeAccountId) {
    resolvedStorage.removeItem(LEGACY_ACCESS_TOKEN_KEY);
    resolvedStorage.removeItem(LEGACY_TOKEN_EXPIRY_KEY);
    resolvedStorage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
    return;
  }

  const tokenState = registry.tokensByAccountId[registry.activeAccountId];
  if (!tokenState?.accessToken) {
    resolvedStorage.removeItem(LEGACY_ACCESS_TOKEN_KEY);
    resolvedStorage.removeItem(LEGACY_TOKEN_EXPIRY_KEY);
    resolvedStorage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
    return;
  }

  resolvedStorage.setItem(LEGACY_ACCESS_TOKEN_KEY, tokenState.accessToken);
  resolvedStorage.setItem(
    LEGACY_TOKEN_EXPIRY_KEY,
    String(tokenState.tokenExpiry),
  );
  if (tokenState.refreshToken && tokenState.refreshToken.trim()) {
    resolvedStorage.setItem(LEGACY_REFRESH_TOKEN_KEY, tokenState.refreshToken);
  } else {
    resolvedStorage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
  }
}

type LegacySettings = {
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
};

function resolveLegacyBackendOrigin(storage: StorageLike): string {
  const settings = readJson<LegacySettings>(storage, USER_SETTINGS_STORAGE_KEY);
  if (!settings?.backendOverrideEnabled || !settings.backendBaseUrl?.trim()) {
    return getDefaultBackendOrigin();
  }

  try {
    return normalizeBackend(settings.backendBaseUrl.trim());
  } catch {
    return getDefaultBackendOrigin();
  }
}

export function migrateLegacySingleAccount(
  storage?: StorageLike,
): AccountRegistry {
  const resolvedStorage = getStorage(storage);
  if (!resolvedStorage) {
    return cloneDefaultRegistry();
  }

  const current = readAccountRegistry(resolvedStorage);
  if (current.migratedLegacy) {
    return current;
  }

  if (current.accounts.length > 0) {
    current.migratedLegacy = true;
    writeRegistry(current, resolvedStorage);
    return current;
  }

  const legacyToken = resolvedStorage.getItem(LEGACY_ACCESS_TOKEN_KEY)?.trim();
  const legacyRefreshToken =
    resolvedStorage.getItem(LEGACY_REFRESH_TOKEN_KEY)?.trim() || "";
  const legacyExpiry = Number.parseInt(
    resolvedStorage.getItem(LEGACY_TOKEN_EXPIRY_KEY) || "0",
    10,
  );

  if (!legacyToken) {
    current.migratedLegacy = true;
    writeRegistry(current, resolvedStorage);
    return current;
  }

  const backendBaseUrl = resolveLegacyBackendOrigin(resolvedStorage);
  const migratedProfile = createOrUpdateAccountProfile(
    {
      email: "legacy-session@lumoralingo.local",
      label: "Legacy Session",
      backendBaseUrl,
      status: "active",
    },
    resolvedStorage,
  );

  const withToken = setAccountToken(
    migratedProfile.id,
    {
      accessToken: legacyToken,
      tokenExpiry: Number.isFinite(legacyExpiry) ? legacyExpiry : 0,
      refreshToken: legacyRefreshToken || undefined,
    },
    resolvedStorage,
  );
  withToken.migratedLegacy = true;
  writeRegistry(withToken, resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);
  return withToken;
}
