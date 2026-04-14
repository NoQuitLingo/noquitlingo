import type { TokenStorage } from "@lumoralingo/api";
import { normalizeBackendOrigin } from "./backendEndpointResolver";

export const ACCOUNT_REGISTRY_STORAGE_KEY = "auth_account_registry_v1";
export const LEGACY_ACCESS_TOKEN_KEY = "access_token";
export const LEGACY_TOKEN_EXPIRY_KEY = "token_expiry";
export const LEGACY_REFRESH_TOKEN_KEY = "refresh_token";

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

export interface LoginAccountAttempt {
  accountId: string;
  createdNewAccount: boolean;
  previousActiveAccountId: string | null;
}

type StorageLike = Pick<TokenStorage, "getItem" | "setItem" | "removeItem">;

type CreateAccountInput = {
  id?: string;
  email: string;
  label?: string;
  backendBaseUrl: string;
  status?: AccountStatus;
};

type MigrateLegacySingleAccountOptions = {
  defaultBackendOrigin: string;
  resolveLegacyBackendOrigin?: () => Promise<string>;
  legacyEmail?: string;
  legacyLabel?: string;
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

async function readJson<T>(
  storage: StorageLike,
  key: string,
): Promise<T | null> {
  const raw = await storage.getItem(key);
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

async function writeRegistry(
  registry: AccountRegistry,
  storage: StorageLike,
): Promise<void> {
  await storage.setItem(ACCOUNT_REGISTRY_STORAGE_KEY, JSON.stringify(registry));
}

function parseTokenExpiry(raw: string | null): number {
  const value = Number.parseInt(raw || "0", 10);
  return Number.isFinite(value) ? value : 0;
}

export async function readAccountRegistry(
  storage: StorageLike,
): Promise<AccountRegistry> {
  const parsed = await readJson<Partial<AccountRegistry>>(
    storage,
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

export async function createOrUpdateAccountProfile(
  input: CreateAccountInput,
  storage: StorageLike,
): Promise<AccountProfile> {
  const backendBaseUrl = normalizeBackend(input.backendBaseUrl);
  const registry = await readAccountRegistry(storage);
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
  await writeRegistry(registry, storage);
  await syncLegacyTokenFromActiveAccount(storage);

  return nextProfile;
}

export async function removeAccountProfile(
  accountId: string,
  storage: StorageLike,
): Promise<AccountRegistry> {
  const registry = await readAccountRegistry(storage);
  registry.accounts = registry.accounts.filter((item) => item.id !== accountId);
  delete registry.tokensByAccountId[accountId];

  if (registry.activeAccountId === accountId) {
    registry.activeAccountId = registry.accounts[0]?.id || null;
  }

  await writeRegistry(registry, storage);
  await syncLegacyTokenFromActiveAccount(storage);
  return registry;
}

export async function setActiveAccount(
  accountId: string,
  storage: StorageLike,
): Promise<AccountRegistry> {
  const registry = await readAccountRegistry(storage);
  const account = registry.accounts.find((item) => item.id === accountId);
  if (!account) {
    return registry;
  }

  account.lastUsedAt = nowIso();
  registry.activeAccountId = accountId;
  await writeRegistry(registry, storage);
  await syncLegacyTokenFromActiveAccount(storage);
  return registry;
}

export async function setAccountToken(
  accountId: string,
  tokenState: AccountTokenState,
  storage: StorageLike,
): Promise<AccountRegistry> {
  const registry = await readAccountRegistry(storage);
  registry.tokensByAccountId[accountId] = {
    accessToken: tokenState.accessToken,
    tokenExpiry: tokenState.tokenExpiry,
    refreshToken: tokenState.refreshToken,
  };
  await writeRegistry(registry, storage);
  await syncLegacyTokenFromActiveAccount(storage);
  return registry;
}

export async function clearAccountToken(
  accountId: string,
  storage: StorageLike,
): Promise<AccountRegistry> {
  const registry = await readAccountRegistry(storage);
  delete registry.tokensByAccountId[accountId];
  await writeRegistry(registry, storage);
  await syncLegacyTokenFromActiveAccount(storage);
  return registry;
}

export async function getActiveAccountProfile(
  storage: StorageLike,
): Promise<AccountProfile | null> {
  const registry = await readAccountRegistry(storage);
  if (!registry.activeAccountId) {
    return null;
  }
  return (
    registry.accounts.find((item) => item.id === registry.activeAccountId) ||
    null
  );
}

export async function getActiveAccountBackendOrigin(
  storage: StorageLike,
): Promise<string> {
  const active = await getActiveAccountProfile(storage);
  return active?.backendBaseUrl || "";
}

export async function syncLegacyTokenFromActiveAccount(
  storage: StorageLike,
): Promise<void> {
  const registry = await readAccountRegistry(storage);
  if (!registry.activeAccountId) {
    await storage.removeItem(LEGACY_ACCESS_TOKEN_KEY);
    await storage.removeItem(LEGACY_TOKEN_EXPIRY_KEY);
    await storage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
    return;
  }

  const tokenState = registry.tokensByAccountId[registry.activeAccountId];
  if (!tokenState?.accessToken) {
    await storage.removeItem(LEGACY_ACCESS_TOKEN_KEY);
    await storage.removeItem(LEGACY_TOKEN_EXPIRY_KEY);
    await storage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
    return;
  }

  await storage.setItem(LEGACY_ACCESS_TOKEN_KEY, tokenState.accessToken);
  await storage.setItem(
    LEGACY_TOKEN_EXPIRY_KEY,
    String(tokenState.tokenExpiry),
  );
  if (tokenState.refreshToken && tokenState.refreshToken.trim()) {
    await storage.setItem(LEGACY_REFRESH_TOKEN_KEY, tokenState.refreshToken);
  } else {
    await storage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
  }
}

export function createAccountAwareTokenStorage(
  storage: StorageLike,
): TokenStorage {
  return {
    getItem: async (key: string) => {
      if (
        key !== LEGACY_ACCESS_TOKEN_KEY &&
        key !== LEGACY_TOKEN_EXPIRY_KEY &&
        key !== LEGACY_REFRESH_TOKEN_KEY
      ) {
        return storage.getItem(key);
      }

      const registry = await readAccountRegistry(storage);
      if (!registry.activeAccountId) {
        return storage.getItem(key);
      }

      const tokenState = registry.tokensByAccountId[registry.activeAccountId];
      if (!tokenState) {
        return storage.getItem(key);
      }

      if (key === LEGACY_ACCESS_TOKEN_KEY) {
        return tokenState.accessToken || null;
      }

      if (key === LEGACY_REFRESH_TOKEN_KEY) {
        return tokenState.refreshToken || null;
      }

      return String(tokenState.tokenExpiry);
    },
    setItem: async (key: string, value: string) => {
      if (
        key !== LEGACY_ACCESS_TOKEN_KEY &&
        key !== LEGACY_TOKEN_EXPIRY_KEY &&
        key !== LEGACY_REFRESH_TOKEN_KEY
      ) {
        await storage.setItem(key, value);
        return;
      }

      const registry = await readAccountRegistry(storage);
      if (!registry.activeAccountId) {
        await storage.setItem(key, value);
        return;
      }

      const previous = registry.tokensByAccountId[registry.activeAccountId] || {
        accessToken: "",
        tokenExpiry: 0,
        refreshToken: "",
      };

      if (key === LEGACY_ACCESS_TOKEN_KEY) {
        await setAccountToken(
          registry.activeAccountId,
          {
            accessToken: value,
            tokenExpiry: previous.tokenExpiry,
            refreshToken: previous.refreshToken,
          },
          storage,
        );
        return;
      }

      if (key === LEGACY_REFRESH_TOKEN_KEY) {
        await setAccountToken(
          registry.activeAccountId,
          {
            accessToken: previous.accessToken,
            tokenExpiry: previous.tokenExpiry,
            refreshToken: value,
          },
          storage,
        );
        return;
      }

      await setAccountToken(
        registry.activeAccountId,
        {
          accessToken: previous.accessToken,
          tokenExpiry: parseTokenExpiry(value),
          refreshToken: previous.refreshToken,
        },
        storage,
      );
    },
    removeItem: async (key: string) => {
      if (
        key !== LEGACY_ACCESS_TOKEN_KEY &&
        key !== LEGACY_TOKEN_EXPIRY_KEY &&
        key !== LEGACY_REFRESH_TOKEN_KEY
      ) {
        await storage.removeItem(key);
        return;
      }

      const registry = await readAccountRegistry(storage);
      if (!registry.activeAccountId) {
        await storage.removeItem(key);
        return;
      }

      await clearAccountToken(registry.activeAccountId, storage);
    },
  };
}

export async function beginLoginAccountAttempt(
  input: {
    email: string;
    backendBaseUrl: string;
  },
  storage: StorageLike,
): Promise<LoginAccountAttempt> {
  const registry = await readAccountRegistry(storage);
  const existingId = registry.accounts.find(
    (item) =>
      item.email.toLowerCase() === input.email.toLowerCase() &&
      item.backendBaseUrl === input.backendBaseUrl,
  )?.id;

  const account = await createOrUpdateAccountProfile(
    {
      email: input.email,
      backendBaseUrl: input.backendBaseUrl,
    },
    storage,
  );

  await setActiveAccount(account.id, storage);

  return {
    accountId: account.id,
    createdNewAccount: !existingId,
    previousActiveAccountId: registry.activeAccountId,
  };
}

export async function rollbackLoginAccountAttempt(
  attempt: LoginAccountAttempt,
  storage: StorageLike,
): Promise<void> {
  if (!attempt.createdNewAccount) {
    return;
  }

  await removeAccountProfile(attempt.accountId, storage);
  if (attempt.previousActiveAccountId) {
    await setActiveAccount(attempt.previousActiveAccountId, storage);
  }
}

export async function migrateLegacySingleAccount(
  storage: StorageLike,
  options: MigrateLegacySingleAccountOptions,
): Promise<AccountRegistry> {
  const current = await readAccountRegistry(storage);
  if (current.migratedLegacy) {
    return current;
  }

  if (current.accounts.length > 0) {
    const next = {
      ...current,
      migratedLegacy: true,
    };
    await writeRegistry(next, storage);
    return next;
  }

  const legacyToken = (await storage.getItem(LEGACY_ACCESS_TOKEN_KEY))?.trim();
  const legacyRefreshToken =
    (await storage.getItem(LEGACY_REFRESH_TOKEN_KEY))?.trim() || "";
  const legacyExpiry = parseTokenExpiry(
    await storage.getItem(LEGACY_TOKEN_EXPIRY_KEY),
  );

  if (!legacyToken) {
    const next = {
      ...current,
      migratedLegacy: true,
    };
    await writeRegistry(next, storage);
    return next;
  }

  const resolvedLegacyOrigin = options.resolveLegacyBackendOrigin
    ? await options.resolveLegacyBackendOrigin()
    : options.defaultBackendOrigin;
  const backendBaseUrl = normalizeBackend(
    resolvedLegacyOrigin || options.defaultBackendOrigin,
  );

  const migratedProfile = await createOrUpdateAccountProfile(
    {
      email: options.legacyEmail || "legacy-session@lumoralingo.local",
      label: options.legacyLabel || "Legacy Session",
      backendBaseUrl,
      status: "active",
    },
    storage,
  );

  const withToken = await setAccountToken(
    migratedProfile.id,
    {
      accessToken: legacyToken,
      tokenExpiry: legacyExpiry,
      refreshToken: legacyRefreshToken || undefined,
    },
    storage,
  );
  const next = {
    ...withToken,
    migratedLegacy: true,
  };
  await writeRegistry(next, storage);
  await syncLegacyTokenFromActiveAccount(storage);
  return next;
}
