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
  useAuthStore,
  useSettingsStore,
  waitForSettingsStoreHydration,
} from "@lumoralingo/store";
import Constants from "expo-constants";
import {
  getActiveMobilePersistenceScope,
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
import { createCacheScope } from "@lumoralingo/shared/client-cache";
import { getMobileClientCache } from "./mobileClientCache";
import { bindMedia3PlaybackCacheOwner } from "../features/podcast/media3Audio";
import {
  markStartupPhase,
  STARTUP_TIMELINE_ENABLED,
} from "../features/diagnostics/startupTimeline";
import { mobileAudioOwnership } from "../services/MobileAudioOwnership";
import { removeAudiobookBackgroundTasksForOwner } from "@lumoralingo/shared/current-activity";

type BackendOverrideSettingsLike = {
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
};

let platformAdaptersInitialized = false;
let settingsStoreUnsubscribe: (() => void) | null = null;
let backendSettingsKey = "";
let applyingSyncedPreferences = false;
let runtimeBindingGeneration = 0;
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

async function syncApiBaseUrlFromRuntime(
  settings: BackendOverrideSettingsLike = useSettingsStore.getState(),
): Promise<string> {
  const generation = ++runtimeBindingGeneration;
  const fallbackApiBaseUrl = detectApiUrl();
  const registry = await readMobileAccountRegistry();
  if (generation !== runtimeBindingGeneration) return currentApiBaseUrl;
  const active = getActiveMobileAccount(registry);
  const resolvedApiBaseUrl = active
    ? normalizeBackendOrigin(active.backendBaseUrl)
    : resolveApiBaseUrlFromSettings(settings, fallbackApiBaseUrl);
  if (resolvedApiBaseUrl !== currentApiBaseUrl) {
    setApiBaseUrl(resolvedApiBaseUrl);
  }
  const scope = active ? createCacheScope(resolvedApiBaseUrl, active.id) : null;
  authService.setSessionScope(scope);
  bindMedia3PlaybackCacheOwner(scope);
  useAuthStore.getState()._bindSession(scope);
  return resolvedApiBaseUrl;
}

async function suspendMobileAuthRuntime() {
  // Start retiring account-bound owners before mutating the registry,
  // including same-backend account changes. UI/cache admission is withdrawn
  // synchronously, while the auth scope remains available until native release
  // facts and account-scoped cancellations have settled.
  runtimeBindingGeneration++;
  const previousScopePromise = Promise.resolve()
    .then(() => getActiveMobilePersistenceScope())
    .catch(() => null);
  const stopActivePromise = mobileAudioOwnership.stopActive();
  bindMedia3PlaybackCacheOwner(null);
  getMobileClientCache().setScope(null);
  useAuthStore.getState()._bindSession(null);

  const previousScope = await previousScopePromise;
  await stopActivePromise;
  if (previousScope) {
    await import("../services/AudiobookDownloadService")
      .then(({ audiobookDownloadService }) =>
        audiobookDownloadService.cancelScope(previousScope.scopeId),
      )
      .catch(() => undefined);
    removeAudiobookBackgroundTasksForOwner(previousScope.scopeId);
  }
  authService.invalidateRuntime();
  authService.setSessionScope(null);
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
  await suspendMobileAuthRuntime();
  const registry = await setActiveAccount(accountId, mobileStorageAdapter);
  invalidateMobilePersistenceScopeCache();
  invalidateAuthenticatedSseHeader();
  await syncApiBaseUrlFromRuntime();
  await hydrateMobilePreferencesFromCache();
  void refreshMobilePreferencesFromNetwork();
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
  const before = await readMobileAccountRegistry();
  const removed = before.accounts.find((account) => account.id === accountId);
  if (before.activeAccountId === accountId) {
    await suspendMobileAuthRuntime();
  }
  const registry = await removeAccountProfile(accountId, mobileStorageAdapter);
  if (removed) {
    const scope = createCacheScope(removed.backendBaseUrl, removed.id);
    await authService
      .forgetCachedSession(scope, mobileStorageAdapter)
      .catch(() => undefined);
    await getMobileClientCache().invalidateScope(scope);
  }
  // Removing another saved account does not change the current runtime. Keep
  // its admitted display, preferences and background owners intact, even offline.
  if (before.activeAccountId === registry.activeAccountId) return registry;
  invalidateMobilePersistenceScopeCache();
  invalidateAuthenticatedSseHeader();
  await syncApiBaseUrlFromRuntime();
  await hydrateMobilePreferencesFromCache();
  void refreshMobilePreferencesFromNetwork();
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
  await suspendMobileAuthRuntime();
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
  await suspendMobileAuthRuntime();
  await rollbackSharedLoginAccountAttempt(attempt, mobileStorageAdapter);
  invalidateMobilePersistenceScopeCache();
  invalidateAuthenticatedSseHeader();
  await syncApiBaseUrlFromRuntime();
  // Restore the previous lease without holding the login form's error feedback
  // behind another online request. No previous account still settles anonymous.
  void useAuthStore.getState().refreshUser();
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
  authService.setRetainedLocalAccessEnabled(true);
  authService.setRequestHeadersProvider(() => ({
    "Accept-Language": getResolvedMobileUiLocale(),
  }));
  setStorageAdapter(mobileStorageAdapter);

  // The session lease, not a persisted Zustand user, enables protected reads.
  useAuthStore.subscribe((state) => {
    // A display-lease expiry is not logout: retained audiobook files keep their
    // already-bound native owner. Explicit account transitions call
    // suspendMobileAuthRuntime(), which revokes playback synchronously.
    if (state.user && state.sessionScope) {
      bindMedia3PlaybackCacheOwner(state.sessionScope);
    }
    getMobileClientCache().setScope(
      state.user && (state.retainedLocalAccess || (state.displayUntil && state.displayUntil > Date.now()))
        ? state.sessionScope
        : null,
    );
    if (STARTUP_TIMELINE_ENABLED && getMobileClientCache().getScope())
      markStartupPhase("auth-admitted");
  });
  authService.subscribeAccessToken((token) => {
    if (token !== null) return;
    if (authService.getTokenClearReason() === "expired") {
      void useAuthStore.getState().refreshUser();
      return;
    }
    const scope = authService.getSessionScope();
    void mobileAudioOwnership.stopActive();
    bindMedia3PlaybackCacheOwner(null);
    useAuthStore.getState()._clearSession();
    if (scope) void getMobileClientCache().invalidateScope(scope);
  });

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
