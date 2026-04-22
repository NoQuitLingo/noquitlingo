import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  normalizeBackendOrigin,
  readAccountRegistry,
  type AccountRegistry,
} from "@lumoralingo/shared";

type MobilePersistenceScope = {
  accountId: string | null;
  backendBaseUrl: string | null;
  scopeId: string;
};

const asyncStorageAdapter = {
  getItem: async (key: string) => AsyncStorage.getItem(key),
  setItem: async (key: string, value: string) =>
    AsyncStorage.setItem(key, value),
  removeItem: async (key: string) => AsyncStorage.removeItem(key),
};

let activeScopePromise: Promise<MobilePersistenceScope> | null = null;

function normalizeBackendScope(value: string | null | undefined): string | null {
  const trimmed = (value || "").trim();
  if (!trimmed) {
    return null;
  }

  try {
    return normalizeBackendOrigin(trimmed);
  } catch {
    return trimmed.replace(/\/$/, "");
  }
}

function buildScopeId(accountId: string | null, backendBaseUrl: string | null) {
  const accountSegment = encodeURIComponent(accountId || "global");
  const backendSegment = encodeURIComponent(backendBaseUrl || "default");
  return `account=${accountSegment}|backend=${backendSegment}`;
}

async function loadActiveScope(): Promise<MobilePersistenceScope> {
  try {
    const registry: AccountRegistry = await readAccountRegistry(asyncStorageAdapter);
    const activeAccount =
      registry.accounts.find((account) => account.id === registry.activeAccountId) ??
      null;
    const backendBaseUrl = normalizeBackendScope(activeAccount?.backendBaseUrl);
    return {
      accountId: registry.activeAccountId || null,
      backendBaseUrl,
      scopeId: buildScopeId(registry.activeAccountId || null, backendBaseUrl),
    };
  } catch {
    return {
      accountId: null,
      backendBaseUrl: null,
      scopeId: buildScopeId(null, null),
    };
  }
}

export function invalidateMobilePersistenceScopeCache() {
  activeScopePromise = null;
}

export async function getActiveMobilePersistenceScope() {
  activeScopePromise ??= loadActiveScope();
  return activeScopePromise;
}

export async function resolveScopedPersistenceKey(
  baseKey: string,
  ...parts: Array<string | number>
) {
  const scope = await getActiveMobilePersistenceScope();
  return [baseKey, scope.scopeId, ...parts.map((part) => String(part))].join(":");
}

export async function migrateLegacyStorageKey(
  scopedKey: string,
  legacyKey: string,
) {
  if (scopedKey === legacyKey) {
    return;
  }

  const scopedValue = await AsyncStorage.getItem(scopedKey);
  if (scopedValue !== null) {
    return;
  }

  const legacyValue = await AsyncStorage.getItem(legacyKey);
  if (legacyValue === null) {
    return;
  }

  await AsyncStorage.setItem(scopedKey, legacyValue);
  await AsyncStorage.removeItem(legacyKey);
}
