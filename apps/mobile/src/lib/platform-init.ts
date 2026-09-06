/**
 * Platform Adapter Initialization for React Native
 *
 * This file sets up the platform-specific adapters for shared hooks.
 * Import this early in your app entry point (_layout.tsx).
 */

import { AppState, AppStateStatus } from "react-native";
import { getLocales } from "expo-localization";
import { resolveInitialExplanationLocale } from "@lumoralingo/i18n";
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
import {
  setStorageAdapter,
  useSettingsStore,
  waitForSettingsStoreHydration,
} from "@lumoralingo/store";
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
import { flushPendingPreviewDiagnostics } from "../features/diagnostics/previewDiagnostics";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";
import { getResolvedMobileUiLocale } from "../i18n/mobileI18n";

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
  // A null server value means this account has never initialized its support
  // locale. Keep the platform-derived local value until it is persisted.
  if (syncable.explanationLocale === null) {
    delete syncable.explanationLocale;
  }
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

export function ensureMobileInitialExplanationLocale(): string {
  const current = useSettingsStore.getState().explanationLocale;
  if (current) return current;
  const resolved = resolveInitialExplanationLocale(
    getLocales().flatMap((locale) =>
      locale.languageTag ? [locale.languageTag] : [],
    ),
  );
  useSettingsStore.getState().setExplanationLocale(resolved);
  return resolved;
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
    reportMobileActionFailure(error, {
      operation: "settings.preferences.sync",
      severity: "warning",
    });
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
  const pendingKey = buildSyncedPreferencesStorageKey({
    backendOrigin: active.backendBaseUrl,
    userId: active.id,
    pending: true,
  });
  let refreshPromise: Promise<void>;
  refreshPromise = (async () => {
    try {
      let snapshot = await preferencesApi.getPreferences();
      if (snapshot.preferences?.explanationLocale === null) {
        snapshot = await preferencesApi.patchPreferences({
          base_revision: snapshot.revision,
          changes: {
            explanationLocale: ensureMobileInitialExplanationLocale(),
          },
        });
      }
      await mobileStorageAdapter.setItem(cacheKey, JSON.stringify(snapshot));
      const pendingRaw = await mobileStorageAdapter.getItem(pendingKey);
      const pending = pendingRaw
        ? extractSyncableSettings(JSON.parse(pendingRaw))
        : {};
      const latestRegistry = await readMobileAccountRegistry();
      const latestActive = getActiveMobileAccount(latestRegistry);
      if (latestActive && getMobileAccountScopeKey(latestActive) === scopeKey) {
        // A foreground read must not erase edits still waiting to be synced.
        applySyncedPreferencesToSettingsStore({
          ...snapshot.preferences,
          ...pending,
        });
      }
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "settings.preferences.refresh",
        severity: "warning",
      });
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
  await waitForSettingsStoreHydration();
  ensureMobileInitialExplanationLocale();
  invalidateMobilePersistenceScopeCache();
  invalidateAuthenticatedSseHeader();
  const resolvedApiBaseUrl = await syncApiBaseUrlFromRuntime();
  await hydrateMobilePreferencesFromCache();
  // Cached preferences are enough to initialize auth and paint the app. A
  // network refresh shares one in-flight request with platform initialization.
  void refreshMobilePreferencesFromNetwork();
  await refreshActiveNativePodcastSyncScopeId().catch((error) => {
    reportMobileActionFailure(error, {
      operation: "podcast.native_sync_scope.initialize",
      severity: "warning",
    });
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
    reportMobileActionFailure(error, {
      operation: "podcast.native_sync_scope.activate_account",
      severity: "warning",
    });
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
    reportMobileActionFailure(error, {
      operation: "podcast.native_sync_scope.remove_account",
      severity: "warning",
    });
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
    reportMobileActionFailure(error, {
      operation: "podcast.native_sync_scope.begin_login",
      severity: "warning",
    });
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
    reportMobileActionFailure(error, {
      operation: "podcast.native_sync_scope.rollback_login",
      severity: "warning",
    });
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
  authService.setRequestHeadersProvider(() => ({
    "Accept-Language": getResolvedMobileUiLocale(),
  }));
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
              void flushPendingPreviewDiagnostics().catch(() => undefined);
            }
          },
        );
        return () => subscription.remove();
      },
    },
    storage: mobileStorageAdapter,
  });

  // 3. Hydrate device settings before subscribing, so startup hydration is
  // never mistaken for a user-authored synced preference change.
  void waitForSettingsStoreHydration()
    .then(() => {
      ensureMobileInitialExplanationLocale();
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
      return syncApiBaseUrlFromRuntime();
    })
    .then(() => {
      // Own this once for the app, not once per shared-hook subscriber. A
      // failed startup read can then recover without signing in again.
      AppState.addEventListener("change", (nextAppState) => {
        if (nextAppState !== "active") return;
        void refreshMobilePreferencesFromNetwork().catch((error) => {
          reportMobileActionFailure(error, {
            operation: "settings.preferences.refresh",
            severity: "warning",
          });
        });
      });
      return syncMobilePreferencesOnce();
    })
    .then(() => refreshActiveNativePodcastSyncScopeId())
    .then(() => refreshActiveWordbookSnapshot())
    .then(() => flushPendingPreviewDiagnostics())
    .catch(() => undefined);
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
}

function detectApiUrl() {
  // 1. Use explicit env override when provided
  const configuredUrl =
    process.env.EXPO_PUBLIC_API_BASE_URL ||
    (Constants.expoConfig?.extra?.apiBaseUrl as string | undefined);
  if (configuredUrl) {
    const normalized = normalizeApiBaseUrl(configuredUrl);
    return normalized;
  }

  // 2. Use Expo's auto-detected host
  if (Constants.expoConfig?.hostUri) {
    const ip = Constants.expoConfig.hostUri.split(":")[0];
    const url = normalizeApiBaseUrl(`http://${ip}:8000`);
    return url;
  }

  // 3. Fallback for simulators and local web
  const fallbackUrl = normalizeApiBaseUrl("http://localhost:8000");
  return fallbackUrl;
}
