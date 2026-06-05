import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Crypto from "expo-crypto";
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
let activeNativePodcastSyncScopeId: string | null = null;
const nativePodcastSyncScopeTokenPromises = new Map<string, Promise<string>>();

const NATIVE_PODCAST_SYNC_SCOPE_TOKENS_KEY =
  "lumoralingo:native-podcast-sync-scope-tokens:v1";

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
  activeNativePodcastSyncScopeId = null;
}

export async function getActiveMobilePersistenceScope() {
  activeScopePromise ??= loadActiveScope();
  return activeScopePromise;
}

function generateNativePodcastSyncScopeToken(): string {
  const token = Crypto.randomUUID?.();
  if (typeof token !== "string" || !token.trim()) {
    throw new Error("Secure native podcast sync scope token generation is unavailable.");
  }
  return token;
}

async function readNativePodcastSyncScopeTokenMap(): Promise<Record<string, string>> {
  const raw = await AsyncStorage.getItem(NATIVE_PODCAST_SYNC_SCOPE_TOKENS_KEY);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter(
        ([key, value]) => key && typeof value === "string" && value.trim(),
      ),
    ) as Record<string, string>;
  } catch {
    return {};
  }
}

export async function getOrCreateNativePodcastSyncScopeToken(rawScopeId: string) {
  const scopeId = rawScopeId.trim();
  if (!scopeId) {
    throw new Error("Native podcast sync scope token requires a raw scope id.");
  }

  const existingPromise = nativePodcastSyncScopeTokenPromises.get(scopeId);
  if (existingPromise) return existingPromise;

  const promise = (async () => {
    const before = await readNativePodcastSyncScopeTokenMap();
    if (before[scopeId]) return before[scopeId];

    const token = generateNativePodcastSyncScopeToken();
    const latest = await readNativePodcastSyncScopeTokenMap();
    if (latest[scopeId]) return latest[scopeId];

    await AsyncStorage.setItem(
      NATIVE_PODCAST_SYNC_SCOPE_TOKENS_KEY,
      JSON.stringify({ ...latest, [scopeId]: token }),
    );
    const confirmed = await readNativePodcastSyncScopeTokenMap();
    const canonical = confirmed[scopeId];
    if (!canonical) {
      throw new Error("Secure native podcast sync scope token was not persisted.");
    }
    return canonical;
  })().finally(() => {
    nativePodcastSyncScopeTokenPromises.delete(scopeId);
  });

  nativePodcastSyncScopeTokenPromises.set(scopeId, promise);
  return promise;
}

export async function refreshActiveNativePodcastSyncScopeId() {
  const activeScope = await getActiveMobilePersistenceScope();
  activeNativePodcastSyncScopeId = await getOrCreateNativePodcastSyncScopeToken(
    activeScope.scopeId,
  );
  return activeNativePodcastSyncScopeId;
}

export function getActiveNativePodcastSyncScopeIdSync() {
  return activeNativePodcastSyncScopeId;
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
