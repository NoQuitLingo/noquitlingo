/**
 * Platform Adapter Initialization for React Native
 *
 * This file sets up the platform-specific adapters for shared hooks.
 * Import this early in your app entry point (_layout.tsx).
 */

import { AppState, AppStateStatus } from "react-native";
import {
  beginLoginAccountAttempt as beginSharedLoginAccountAttempt,
  createAccountAwareTokenStorage,
  getActiveAccountBackendOrigin,
  buildSyncedPreferencesStorageKey,
  extractSyncableSettings,
  migrateLegacySingleAccount,
  normalizeBackendOrigin,
  readAccountRegistry,
  removeAccountProfile,
  rollbackLoginAccountAttempt as rollbackSharedLoginAccountAttempt,
  setActiveAccount,
  setPlatformAdapter,
  type AccountRegistry,
  type LoginAccountAttempt,
} from "@lumoralingo/shared";
import { authService, preferencesApi } from "@lumoralingo/api";
import { setStorageAdapter, useSettingsStore } from "@lumoralingo/store";
import Constants from "expo-constants";
import {
  invalidateMobilePersistenceScopeCache,
  refreshActiveNativePodcastSyncScopeId,
} from "./persistenceScope";
import { refreshActiveWordbookSnapshot } from "./activeWordbookSnapshot";
import {
  invalidateAuthenticatedSseHeader,
  warmAuthenticatedSseHeader,
} from "./sseAuthCache";
import { mobileStorageAsync } from "./mmkvStorage";
import { flushPendingReadingPreviewDiagnostics } from "../features/reading/previewDiagnostics";

type BackendOverrideSettingsLike = {
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
};

let platformAdaptersInitialized = false;
let settingsStoreUnsubscribe: (() => void) | null = null;
let backendSettingsKey = "";
let applyingSyncedPreferences = false;
const mobilePreferencesRefreshPromises = new Map<string, Promise<void>>();

const SETTINGS_STORAGE_KEY = "lumoralingo-settings";

const mobileStorageAdapter = mobileStorageAsync;

type MobileAccountScope = {
  id: string;
  backendBaseUrl: string;
};

function getActiveMobileAccount(
  registry: AccountRegistry,
): MobileAccountScope | null {
  const active = registry.accounts.find(
    (account) => account.id === registry.activeAccountId,
  );
  if (!active) {
    return null;
  }
  return { id: active.id, backendBaseUrl: active.backendBaseUrl };
}

export function applySyncedPreferencesToSettingsStore(
  preferences: Record<string, unknown> | null | undefined,
) {
  if (!preferences) {
    return;
  }
  const syncable = extractSyncableSettings(preferences);
  if (Object.keys(syncable).length === 0) {
    return;
  }
  applyingSyncedPreferences = true;
  try {
    useSettingsStore.setState(syncable);
  } finally {
    applyingSyncedPreferences = false;
  }
}

function getSyncableSettingsChanges(
  state: Record<string, unknown>,
  previousState: Record<string, unknown>,
) {
  const current = extractSyncableSettings(state);
  const previous = extractSyncableSettings(previousState);
  const changes: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(current)) {
    if (JSON.stringify(value) !== JSON.stringify(previous[key])) {
      changes[key] = value;
    }
  }
  return changes;
}

async function writeMobileSyncedPreferencesPatch(
  changes: Record<string, unknown>,
) {
  const syncableChanges = extractSyncableSettings(changes);
  if (Object.keys(syncableChanges).length === 0) {
    return;
  }

  const registry = await readMobileAccountRegistry();
  const active = getActiveMobileAccount(registry);
  if (!active) {
    return;
  }

  const pendingKey = buildSyncedPreferencesStorageKey({
    backendOrigin: active.backendBaseUrl,
    userId: active.id,
    pending: true,
  });
  const cacheKey = buildSyncedPreferencesStorageKey({
    backendOrigin: active.backendBaseUrl,
    userId: active.id,
  });
  const pendingRaw = await mobileStorageAdapter.getItem(pendingKey);
  const pending = pendingRaw
    ? (JSON.parse(pendingRaw) as Record<string, unknown>)
    : {};
  const nextPending = { ...pending, ...syncableChanges };
  await mobileStorageAdapter.setItem(pendingKey, JSON.stringify(nextPending));

  try {
    const snapshot = await preferencesApi.patchPreferences({
      changes: nextPending,
    });
    await mobileStorageAdapter.removeItem(pendingKey);
    await mobileStorageAdapter.setItem(cacheKey, JSON.stringify(snapshot));
    applySyncedPreferencesToSettingsStore(snapshot.preferences);
  } catch (error) {
    console.warn("[Platform] Failed to sync account preferences", error);
  }
}

async function flushCachedMobilePreferences(active: MobileAccountScope) {
  const cacheKey = buildSyncedPreferencesStorageKey({
    backendOrigin: active.backendBaseUrl,
    userId: active.id,
  });
  const cached = await mobileStorageAdapter.getItem(cacheKey);
  if (!cached) {
    return;
  }
  try {
    const snapshot = JSON.parse(cached) as {
      preferences?: Record<string, unknown>;
    };
    applySyncedPreferencesToSettingsStore(snapshot.preferences);
  } catch {
    await mobileStorageAdapter.removeItem(cacheKey);
  }
}

function getMobileAccountScopeKey(active: MobileAccountScope) {
  return `${active.id}@${active.backendBaseUrl}`;
}

export async function hydrateMobilePreferencesFromCache() {
  const registry = await readMobileAccountRegistry();
  const active = getActiveMobileAccount(registry);
  if (!active) {
    return;
  }

  await flushCachedMobilePreferences(active);
}

async function refreshMobilePreferencesFromNetwork() {
  const registry = await readMobileAccountRegistry();
  const active = getActiveMobileAccount(registry);
  if (!active) {
    return;
  }

  const scopeKey = getMobileAccountScopeKey(active);
  const existing = mobilePreferencesRefreshPromises.get(scopeKey);
  if (existing) return existing;

  const cacheKey = buildSyncedPreferencesStorageKey({
    backendOrigin: active.backendBaseUrl,
    userId: active.id,
  });
  let refreshPromise: Promise<void>;
  refreshPromise = (async () => {
    try {
      const snapshot = await preferencesApi.getPreferences();
      await mobileStorageAdapter.setItem(cacheKey, JSON.stringify(snapshot));
      const latestRegistry = await readMobileAccountRegistry();
      const latestActive = getActiveMobileAccount(latestRegistry);
      if (latestActive && getMobileAccountScopeKey(latestActive) === scopeKey) {
        applySyncedPreferencesToSettingsStore(snapshot.preferences);
      }
    } catch (error) {
      console.warn("[Platform] Failed to sync account preferences", error);
    }
  })().finally(() => {
    if (mobilePreferencesRefreshPromises.get(scopeKey) === refreshPromise) {
      mobilePreferencesRefreshPromises.delete(scopeKey);
    }
  });
  mobilePreferencesRefreshPromises.set(scopeKey, refreshPromise);
  return refreshPromise;
}

export async function syncMobilePreferencesOnce() {
  await hydrateMobilePreferencesFromCache();
  await refreshMobilePreferencesFromNetwork();
}

function normalizeApiBaseUrl(input: string): string {
  const trimmed = input.trim();
  if (!trimmed) {
    return "";
  }

  try {
    return normalizeBackendOrigin(trimmed);
  } catch {
    return trimmed.replace(/\/$/, "");
  }
}

function resolveApiBaseUrlFromSettings(
  settings: BackendOverrideSettingsLike,
  fallbackApiBaseUrl: string,
): string {
  if (!settings.backendOverrideEnabled) {
    return fallbackApiBaseUrl;
  }

  const override = settings.backendBaseUrl?.trim();
  if (!override) {
    return fallbackApiBaseUrl;
  }

  try {
    return normalizeBackendOrigin(override);
  } catch {
    console.warn("[Platform] Invalid backend override URL, using fallback.");
    return fallbackApiBaseUrl;
  }
}

function getBackendSettingsKey(settings: BackendOverrideSettingsLike): string {
  return `${Boolean(settings.backendOverrideEnabled)}::${settings.backendBaseUrl?.trim() || ""}`;
}

export function shouldSyncApiBaseUrlForSettingsChange({
  previousBackendSettingsKey,
  settings,
  syncApiBaseUrlFromRuntime,
}: {
  previousBackendSettingsKey: string;
  settings: BackendOverrideSettingsLike;
  syncApiBaseUrlFromRuntime: (settings: BackendOverrideSettingsLike) => void;
}): string {
  const nextBackendSettingsKey = getBackendSettingsKey(settings);
  if (nextBackendSettingsKey === previousBackendSettingsKey) {
    return previousBackendSettingsKey;
  }

  syncApiBaseUrlFromRuntime(settings);
  return nextBackendSettingsKey;
}

async function resolveLegacyBackendOriginFromStorage(
  fallbackApiBaseUrl: string,
): Promise<string> {
  try {
    const raw = await mobileStorageAdapter.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) {
      return fallbackApiBaseUrl;
    }

    const parsed = JSON.parse(raw) as {
      state?: BackendOverrideSettingsLike;
    };
    const state = parsed?.state;
    if (!state) {
      return fallbackApiBaseUrl;
    }

    return resolveApiBaseUrlFromSettings(state, fallbackApiBaseUrl);
  } catch {
    return fallbackApiBaseUrl;
  }
}

async function resolveApiBaseUrl(
  settings: BackendOverrideSettingsLike,
  fallbackApiBaseUrl: string,
): Promise<string> {
  const activeOrigin =
    await getActiveAccountBackendOrigin(mobileStorageAdapter);
  if (activeOrigin) {
    try {
      return normalizeBackendOrigin(activeOrigin);
    } catch {
      return fallbackApiBaseUrl;
    }
  }

  return resolveApiBaseUrlFromSettings(settings, fallbackApiBaseUrl);
}

async function syncApiBaseUrlFromRuntime(
  settings: BackendOverrideSettingsLike = useSettingsStore.getState(),
): Promise<string> {
  const fallbackApiBaseUrl = detectApiUrl();
  const resolvedApiBaseUrl = await resolveApiBaseUrl(
    settings,
    fallbackApiBaseUrl,
  );
  if (resolvedApiBaseUrl !== currentApiBaseUrl) {
    setApiBaseUrl(resolvedApiBaseUrl);
  }
  return resolvedApiBaseUrl;
}

export async function initializeAuthRuntimeFromStorage(): Promise<string> {
  const fallbackApiBaseUrl = detectApiUrl();
  await migrateLegacySingleAccount(mobileStorageAdapter, {
    defaultBackendOrigin: fallbackApiBaseUrl,
    resolveLegacyBackendOrigin: () =>
      resolveLegacyBackendOriginFromStorage(fallbackApiBaseUrl),
  });
  invalidateMobilePersistenceScopeCache();
  invalidateAuthenticatedSseHeader();
  const resolvedApiBaseUrl = await syncApiBaseUrlFromRuntime();
  await hydrateMobilePreferencesFromCache();
  // Cached preferences are enough to initialize auth and paint the app. A
  // network refresh shares one in-flight request with platform initialization.
  void refreshMobilePreferencesFromNetwork();
  await refreshActiveNativePodcastSyncScopeId().catch((error) => {
    console.warn(
      "[Platform] Failed to refresh native podcast sync scope:",
      error,
    );
  });
  void warmAuthenticatedSseHeader();
  return resolvedApiBaseUrl;
}

export async function readMobileAccountRegistry(): Promise<AccountRegistry> {
  return readAccountRegistry(mobileStorageAdapter);
}

export async function activateMobileAccountById(
  accountId: string,
): Promise<AccountRegistry> {
  const registry = await setActiveAccount(accountId, mobileStorageAdapter);
  invalidateMobilePersistenceScopeCache();
  invalidateAuthenticatedSseHeader();
  await syncApiBaseUrlFromRuntime();
  await syncMobilePreferencesOnce();
  await refreshActiveNativePodcastSyncScopeId().catch((error) => {
    console.warn(
      "[Platform] Failed to refresh native podcast sync scope:",
      error,
    );
  });
  void warmAuthenticatedSseHeader();
  return registry;
}

export async function removeMobileAccountById(
  accountId: string,
): Promise<AccountRegistry> {
  const registry = await removeAccountProfile(accountId, mobileStorageAdapter);
  invalidateMobilePersistenceScopeCache();
  invalidateAuthenticatedSseHeader();
  await syncApiBaseUrlFromRuntime();
  await syncMobilePreferencesOnce();
  await refreshActiveNativePodcastSyncScopeId().catch((error) => {
    console.warn(
      "[Platform] Failed to refresh native podcast sync scope:",
      error,
    );
  });
  void warmAuthenticatedSseHeader();
  return registry;
}

export async function beginMobileLoginAccountAttempt(input: {
  email: string;
  backendBaseUrl: string;
}): Promise<LoginAccountAttempt> {
  const attempt = await beginSharedLoginAccountAttempt(
    input,
    mobileStorageAdapter,
  );
  invalidateMobilePersistenceScopeCache();
  invalidateAuthenticatedSseHeader();
  await syncApiBaseUrlFromRuntime();
  await refreshActiveNativePodcastSyncScopeId().catch((error) => {
    console.warn(
      "[Platform] Failed to refresh native podcast sync scope:",
      error,
    );
  });
  return attempt;
}

export async function rollbackMobileLoginAccountAttempt(
  attempt: LoginAccountAttempt,
): Promise<void> {
  await rollbackSharedLoginAccountAttempt(attempt, mobileStorageAdapter);
  invalidateMobilePersistenceScopeCache();
  invalidateAuthenticatedSseHeader();
  await syncApiBaseUrlFromRuntime();
  await refreshActiveNativePodcastSyncScopeId().catch((error) => {
    console.warn(
      "[Platform] Failed to refresh native podcast sync scope:",
      error,
    );
  });
  void warmAuthenticatedSseHeader();
}

/**
 * Initialize all platform adapters
 */
export function initializePlatformAdapters() {
  if (platformAdaptersInitialized) {
    return;
  }
  platformAdaptersInitialized = true;

  // 1. Set storage adapter for auth tokens and store persistence
  authService.setStorage(createAccountAwareTokenStorage(mobileStorageAdapter));
  setStorageAdapter(mobileStorageAdapter);

  // 2. Set platform adapter for shared hooks
  setPlatformAdapter({
    visibility: {
      onVisibilityChange: (callback) => {
        const subscription = AppState.addEventListener(
          "change",
          (nextAppState: AppStateStatus) => {
            callback(nextAppState === "active");
            if (nextAppState === "active") {
              void refreshActiveWordbookSnapshot().catch(() => undefined);
              void flushPendingReadingPreviewDiagnostics().catch(
                () => undefined,
              );
            }
          },
        );
        return () => subscription.remove();
      },
    },
    storage: mobileStorageAdapter,
  });

  console.log("[Platform] Adapters initialized for React Native");

  // 3. Resolve API base URL from account-aware runtime state.
  void syncApiBaseUrlFromRuntime()
    .then(() => syncMobilePreferencesOnce())
    .then(() => refreshActiveNativePodcastSyncScopeId())
    .then(() => refreshActiveWordbookSnapshot())
    .then(() => flushPendingReadingPreviewDiagnostics())
    .catch(() => undefined);

  settingsStoreUnsubscribe?.();
  backendSettingsKey = getBackendSettingsKey(useSettingsStore.getState());
  settingsStoreUnsubscribe = useSettingsStore.subscribe(
    (state, previousState) => {
      backendSettingsKey = shouldSyncApiBaseUrlForSettingsChange({
        previousBackendSettingsKey: backendSettingsKey,
        settings: state,
        syncApiBaseUrlFromRuntime: (nextSettings) => {
          void syncApiBaseUrlFromRuntime(nextSettings);
        },
      });
      if (applyingSyncedPreferences) {
        return;
      }
      const syncableChanges = getSyncableSettingsChanges(
        state as unknown as Record<string, unknown>,
        previousState as unknown as Record<string, unknown>,
      );
      if (Object.keys(syncableChanges).length > 0) {
        void writeMobileSyncedPreferencesPatch(syncableChanges);
      }
    },
  );
}

export let currentApiBaseUrl = "";

export function getApiBaseUrl() {
  return currentApiBaseUrl;
}

/**
 * Set the API base URL for mobile
 */
export function setApiBaseUrl(url: string) {
  const normalizedUrl = normalizeApiBaseUrl(url);
  currentApiBaseUrl = normalizedUrl;
  authService.setBaseUrl(normalizedUrl);
  console.log("[Platform] API base URL set to:", normalizedUrl);
}

function detectApiUrl() {
  // 1. Use explicit env override when provided
  const configuredUrl =
    process.env.EXPO_PUBLIC_API_BASE_URL ||
    (Constants.expoConfig?.extra?.apiBaseUrl as string | undefined);
  if (configuredUrl) {
    const normalized = normalizeApiBaseUrl(configuredUrl);
    console.log(`[Platform] Using configured API URL: ${normalized}`);
    return normalized;
  }

  // 2. Use Expo's auto-detected host
  if (Constants.expoConfig?.hostUri) {
    const ip = Constants.expoConfig.hostUri.split(":")[0];
    const url = normalizeApiBaseUrl(`http://${ip}:8000`);
    console.log(
      `[Platform] Auto-detected host: ${url} (from ${Constants.expoConfig.hostUri})`,
    );
    return url;
  }

  // 3. Fallback for simulators and local web
  const fallbackUrl = normalizeApiBaseUrl("http://localhost:8000");
  console.log(`[Platform] Using fallback URL: ${fallbackUrl}`);
  return fallbackUrl;
}
