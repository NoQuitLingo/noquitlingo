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
export type SyncAccountStorage = {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
};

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

type MigrateLegacySingleAccountSyncOptions = Omit<
  MigrateLegacySingleAccountOptions,
  "resolveLegacyBackendOrigin"
> & {
  resolveLegacyBackendOrigin?: () => string;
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

export function createAccountId(): string {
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

function writeRegistrySync(
  registry: AccountRegistry,
  storage: SyncAccountStorage,
): void {
  storage.setItem(ACCOUNT_REGISTRY_STORAGE_KEY, JSON.stringify(registry));
}

function readJsonSync<T>(storage: SyncAccountStorage, key: string): T | null {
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

function parseTokenExpiry(raw: string | null): number {
  const value = Number.parseInt(raw || "0", 10);
  return Number.isFinite(value) ? value : 0;
}

function normalizeAccountRegistry(
  parsed: Partial<AccountRegistry> | null,
): AccountRegistry {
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
        (item.backendBaseUrl == null || typeof item.backendBaseUrl === "string")
      );
    })
    .map((item) => ({
      id: item.id,
      email: item.email,
      label: item.label,
      // Old profiles could leave the installation's default implicit.
      backendBaseUrl: item.backendBaseUrl ?? "",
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

export async function readAccountRegistry(
  storage: StorageLike,
): Promise<AccountRegistry> {
  return normalizeAccountRegistry(
    await readJson<Partial<AccountRegistry>>(
      storage,
      ACCOUNT_REGISTRY_STORAGE_KEY,
    ),
  );
}

export function readAccountRegistrySync(
  storage: SyncAccountStorage,
): AccountRegistry {
  return normalizeAccountRegistry(
    readJsonSync<Partial<AccountRegistry>>(
      storage,
      ACCOUNT_REGISTRY_STORAGE_KEY,
    ),
  );
}

function findProfileIndex(
  registry: AccountRegistry,
  input: CreateAccountInput,
  backendBaseUrl: string,
): number {
  return registry.accounts.findIndex((item) => {
    if (input.id && item.id === input.id) {
      if (normalizeBackend(item.backendBaseUrl) !== backendBaseUrl)
        throw new Error("Cannot change a saved account's backend");
      return true;
    }
    return (
      item.email.toLowerCase() === input.email.toLowerCase() &&
      normalizeBackend(item.backendBaseUrl) === backendBaseUrl
    );
  });
}

export async function createOrUpdateAccountProfile(
  input: CreateAccountInput,
  storage: StorageLike,
): Promise<AccountProfile> {
  const backendBaseUrl = normalizeBackend(input.backendBaseUrl);
  const registry = await readAccountRegistry(storage);
  const timestamp = nowIso();

  const existingIndex = findProfileIndex(registry, input, backendBaseUrl);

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

export function createOrUpdateAccountProfileSync(
  input: CreateAccountInput,
  storage: SyncAccountStorage,
): AccountProfile {
  const backendBaseUrl = normalizeBackend(input.backendBaseUrl);
  const registry = readAccountRegistrySync(storage);
  const timestamp = nowIso();

  const existingIndex = findProfileIndex(registry, input, backendBaseUrl);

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
  writeRegistrySync(registry, storage);
  syncLegacyTokenFromActiveAccountSync(storage);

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
    registry.activeAccountId = null;
  }

  await writeRegistry(registry, storage);
  await syncLegacyTokenFromActiveAccount(storage);
  return registry;
}

export function removeAccountProfileSync(
  accountId: string,
  storage: SyncAccountStorage,
): AccountRegistry {
  const registry = readAccountRegistrySync(storage);
  registry.accounts = registry.accounts.filter((item) => item.id !== accountId);
  delete registry.tokensByAccountId[accountId];

  if (registry.activeAccountId === accountId) {
    registry.activeAccountId = null;
  }

  writeRegistrySync(registry, storage);
  syncLegacyTokenFromActiveAccountSync(storage);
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

export function setActiveAccountSync(
  accountId: string,
  storage: SyncAccountStorage,
): AccountRegistry {
  const registry = readAccountRegistrySync(storage);
  const account = registry.accounts.find((item) => item.id === accountId);
  if (!account) {
    return registry;
  }

  account.lastUsedAt = nowIso();
  registry.activeAccountId = accountId;
  writeRegistrySync(registry, storage);
  syncLegacyTokenFromActiveAccountSync(storage);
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

export function setAccountTokenSync(
  accountId: string,
  tokenState: AccountTokenState,
  storage: SyncAccountStorage,
): AccountRegistry {
  const registry = readAccountRegistrySync(storage);
  registry.tokensByAccountId[accountId] = {
    accessToken: tokenState.accessToken,
    tokenExpiry: tokenState.tokenExpiry,
    refreshToken: tokenState.refreshToken,
  };
  writeRegistrySync(registry, storage);
  syncLegacyTokenFromActiveAccountSync(storage);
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

export function clearAccountTokenSync(
  accountId: string,
  storage: SyncAccountStorage,
): AccountRegistry {
  const registry = readAccountRegistrySync(storage);
  delete registry.tokensByAccountId[accountId];
  writeRegistrySync(registry, storage);
  syncLegacyTokenFromActiveAccountSync(storage);
  return registry;
}

/** A normal password login may resume the explicitly selected profile after
 * logout. Never route credentials to an inactive server just by matching email.
 * Add Account and an explicit server change are new connection intents. */
export function getReturningLoginBackend(
  registry: AccountRegistry,
  email: string,
): string | null {
  const active = registry.accounts.find(
    (account) => account.id === registry.activeAccountId,
  );
  if (!active || active.email.toLowerCase() !== email.trim().toLowerCase())
    return null;
  return normalizeBackend(active.backendBaseUrl);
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

export function getActiveAccountProfileSync(
  storage: SyncAccountStorage,
): AccountProfile | null {
  const registry = readAccountRegistrySync(storage);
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

export function getActiveAccountBackendOriginSync(
  storage: SyncAccountStorage,
): string {
  const active = getActiveAccountProfileSync(storage);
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

export function syncLegacyTokenFromActiveAccountSync(
  storage: SyncAccountStorage,
): void {
  const registry = readAccountRegistrySync(storage);
  if (!registry.activeAccountId) {
    storage.removeItem(LEGACY_ACCESS_TOKEN_KEY);
    storage.removeItem(LEGACY_TOKEN_EXPIRY_KEY);
    storage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
    return;
  }

  const tokenState = registry.tokensByAccountId[registry.activeAccountId];
  if (!tokenState?.accessToken) {
    storage.removeItem(LEGACY_ACCESS_TOKEN_KEY);
    storage.removeItem(LEGACY_TOKEN_EXPIRY_KEY);
    storage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
    return;
  }

  storage.setItem(LEGACY_ACCESS_TOKEN_KEY, tokenState.accessToken);
  storage.setItem(LEGACY_TOKEN_EXPIRY_KEY, String(tokenState.tokenExpiry));
  if (tokenState.refreshToken && tokenState.refreshToken.trim()) {
    storage.setItem(LEGACY_REFRESH_TOKEN_KEY, tokenState.refreshToken);
  } else {
    storage.removeItem(LEGACY_REFRESH_TOKEN_KEY);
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
        return registry.migratedLegacy ? null : storage.getItem(key);
      }

      // The legacy mirror may still belong to the previous selection.
      const tokenState = registry.tokensByAccountId[registry.activeAccountId];
      if (!tokenState) return null;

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
    createdNewAccount: !registry.accounts.some(
      (item) => item.id === account.id,
    ),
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
  // Verification may have committed a canonical owner, or a later account may
  // have been selected. An obsolete attempt cannot roll either one back.
  if (
    (await readAccountRegistry(storage)).activeAccountId !== attempt.accountId
  )
    return;

  await removeAccountProfile(attempt.accountId, storage);
  if (attempt.previousActiveAccountId) {
    await setActiveAccount(attempt.previousActiveAccountId, storage);
  }
}

export function beginLoginAccountAttemptSync(
  input: {
    email: string;
    backendBaseUrl: string;
  },
  storage: SyncAccountStorage,
): LoginAccountAttempt {
  const registry = readAccountRegistrySync(storage);
  const account = createOrUpdateAccountProfileSync(
    {
      email: input.email,
      backendBaseUrl: input.backendBaseUrl,
    },
    storage,
  );

  setActiveAccountSync(account.id, storage);

  return {
    accountId: account.id,
    createdNewAccount: !registry.accounts.some(
      (item) => item.id === account.id,
    ),
    previousActiveAccountId: registry.activeAccountId,
  };
}

export function rollbackLoginAccountAttemptSync(
  attempt: LoginAccountAttempt,
  storage: SyncAccountStorage,
): void {
  if (!attempt.createdNewAccount) {
    return;
  }
  if (readAccountRegistrySync(storage).activeAccountId !== attempt.accountId)
    return;

  removeAccountProfileSync(attempt.accountId, storage);
  if (attempt.previousActiveAccountId) {
    setActiveAccountSync(attempt.previousActiveAccountId, storage);
  }
}

/** Materialize every old implicit deployment before a new build can choose
 * an address. This includes inactive rows in already-migrated v1 registries. */
function pinImplicitBackends(
  registry: AccountRegistry,
  defaultBackendOrigin: string,
): boolean {
  let changed = false;
  for (const account of registry.accounts) {
    if (account.backendBaseUrl.trim()) continue;
    account.backendBaseUrl = normalizeBackend(defaultBackendOrigin);
    changed = true;
  }
  return changed;
}

export async function migrateLegacySingleAccount(
  storage: StorageLike,
  options: MigrateLegacySingleAccountOptions,
): Promise<AccountRegistry> {
  const current = await readAccountRegistry(storage);
  if (current.accounts.length > 0 || current.migratedLegacy) {
    const pinned = pinImplicitBackends(current, options.defaultBackendOrigin);
    if (pinned || !current.migratedLegacy) {
      current.migratedLegacy = true;
      await writeRegistry(current, storage);
    }
    return current;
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

export function migrateLegacySingleAccountSync(
  storage: SyncAccountStorage,
  options: MigrateLegacySingleAccountSyncOptions,
): AccountRegistry {
  const current = readAccountRegistrySync(storage);
  if (current.accounts.length > 0 || current.migratedLegacy) {
    const pinned = pinImplicitBackends(current, options.defaultBackendOrigin);
    if (pinned || !current.migratedLegacy) {
      current.migratedLegacy = true;
      writeRegistrySync(current, storage);
    }
    return current;
  }

  const legacyToken = storage.getItem(LEGACY_ACCESS_TOKEN_KEY)?.trim();
  const legacyRefreshToken =
    storage.getItem(LEGACY_REFRESH_TOKEN_KEY)?.trim() || "";
  const legacyExpiry = parseTokenExpiry(
    storage.getItem(LEGACY_TOKEN_EXPIRY_KEY),
  );

  if (!legacyToken) {
    const next = {
      ...current,
      migratedLegacy: true,
    };
    writeRegistrySync(next, storage);
    return next;
  }

  const resolvedLegacyOrigin = options.resolveLegacyBackendOrigin
    ? options.resolveLegacyBackendOrigin()
    : options.defaultBackendOrigin;
  const backendBaseUrl = normalizeBackend(
    resolvedLegacyOrigin || options.defaultBackendOrigin,
  );

  const migratedProfile = createOrUpdateAccountProfileSync(
    {
      email: options.legacyEmail || "legacy-session@lumoralingo.local",
      label: options.legacyLabel || "Legacy Session",
      backendBaseUrl,
      status: "active",
    },
    storage,
  );

  const withToken = setAccountTokenSync(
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
  writeRegistrySync(next, storage);
  syncLegacyTokenFromActiveAccountSync(storage);
  return next;
}
