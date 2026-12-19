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
  extractSyncableSettings,
  preferenceJournal,
  type PreferenceJournal,
  migrateLegacySingleAccount,
  normalizeBackendOrigin,
  readAccountRegistry,
  resolveVerifiedAccountOwner,
  removeAccountProfile,
  rollbackLoginAccountAttempt as rollbackSharedLoginAccountAttempt,
  setActiveAccount,
  setPlatformAdapter,
  type AccountRegistry,
  type LoginAccountAttempt,
} from "@lumoralingo/shared";
import {
  authService,
  AuthRuntimeChangedError,
  preferencesApi,
} from "@lumoralingo/api";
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
import { setVerificationOnlyClientScope } from "@lumoralingo/shared/client-policy";
import { getMobileClientCache } from "./mobileClientCache";
import { bindPodcastPlaybackCacheOwner } from "../features/podcast/podcastPlaybackCache";
import {
  markStartupPhase,
  STARTUP_TIMELINE_ENABLED,
} from "../features/diagnostics/startupTimeline";
import { mobileAudioOwnership } from "../services/MobileAudioOwnership";
import { removeAudiobookBackgroundTasksForOwner } from "@lumoralingo/shared/current-activity";
import {
  holdNativeLookupProjection,
  refreshNativeLookupProjection,
  retireNativeLookupProjection,
} from "../features/dictionary/nativeLookupProjection";

type BackendOverrideSettingsLike = {
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
};

const SETTINGS_STORAGE_KEY = "lumoralingo-settings";
const mobileStorageAdapter = mobileStorageAsync;

function createPlatformRuntime() {
  return {
    authService,
    authStore: useAuthStore,
    settingsStore: useSettingsStore,
    storage: mobileStorageAdapter,
    tokenStorage: createAccountAwareTokenStorage(mobileStorageAdapter),
    initialized: false,
    disposed: false,
    subscriptions: [] as Array<() => void>,
    settingsStoreUnsubscribe: null as (() => void) | null,
    backendSettingsKey: "",
    applyingSyncedPreferences: false,
    runtimeBindingGeneration: 0,
    pendingVerifiedOwnerScope: null as string | null,
    mobilePreferencesRefreshPromises: new Map<string, Promise<void>>(),
    mobilePreferenceLocalWrites: new Set<Promise<void>>(),
    activeMobilePreferences: null as {
      key: string;
      owner: PreferenceJournal;
      unsubscribe: () => void;
    } | null,
    currentApiBaseUrl: "",
  };
}

// Fast Refresh can re-evaluate this module while auth/store singletons survive.
// Keep their adapter, subscriptions and routing epochs in the same JS lifetime.
const runtimeHost = globalThis as typeof globalThis & {
  __lumoraMobilePlatformRuntimeV1?: ReturnType<typeof createPlatformRuntime>;
};
const previousRuntime = runtimeHost.__lumoraMobilePlatformRuntimeV1;
if (
  previousRuntime &&
  (previousRuntime.authService !== authService ||
    previousRuntime.authStore !== useAuthStore ||
    previousRuntime.settingsStore !== useSettingsStore ||
    previousRuntime.storage !== mobileStorageAdapter)
) {
  previousRuntime.disposed = true;
  previousRuntime.runtimeBindingGeneration++;
  previousRuntime.settingsStoreUnsubscribe?.();
  previousRuntime.subscriptions.forEach((unsubscribe) => unsubscribe());
  previousRuntime.activeMobilePreferences?.unsubscribe();
  previousRuntime.activeMobilePreferences?.owner.retire();
  previousRuntime.authService.invalidateRuntime();
  previousRuntime.authStore.getState()._bindSession(null);
}
const runtime =
  previousRuntime && !previousRuntime.disposed
    ? previousRuntime
    : (runtimeHost.__lumoraMobilePlatformRuntimeV1 = createPlatformRuntime());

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
  configuredKeys?: readonly string[],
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
  if (Object.keys(syncable).length === 0 && configuredKeys === undefined) {
    return;
  }
  runtime.applyingSyncedPreferences = true;
  try {
    useSettingsStore.setState({
      ...syncable,
      ...(configuredKeys !== undefined ||
      Object.hasOwn(syncable, "enabledDictionarySourceIds")
        ? {
            enabledDictionarySourceSelectionExplicit:
              configuredKeys?.includes("enabledDictionarySourceIds") === true ||
              (Array.isArray(syncable.enabledDictionarySourceIds) &&
                syncable.enabledDictionarySourceIds.length > 0),
            enabledDictionarySourceIds: Array.isArray(
              syncable.enabledDictionarySourceIds,
            )
              ? (syncable.enabledDictionarySourceIds as string[])
              : [],
          }
        : {}),
    });
  } finally {
    runtime.applyingSyncedPreferences = false;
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
  if (
    state.enabledDictionarySourceSelectionExplicit === true &&
    previousState.enabledDictionarySourceSelectionExplicit !== true
  )
    changes.enabledDictionarySourceIds = current.enabledDictionarySourceIds;
  return changes;
}

function getMobileAccountScopeKey(active: MobileAccountScope) {
  return `${active.id}@${active.backendBaseUrl}`;
}

function retireMobilePreferences() {
  if (!runtime.activeMobilePreferences) return;
  runtime.activeMobilePreferences.unsubscribe();
  runtime.activeMobilePreferences.owner.retire();
  runtime.activeMobilePreferences = null;
  if (useSettingsStore.getState().liveAssistantModel !== undefined) {
    // Undefined withdraws the choice; null would enable sole-model inference.
    useSettingsStore.setState({ liveAssistantModel: undefined });
  }
}

function bindMobilePreferences(active: MobileAccountScope) {
  const key = getMobileAccountScopeKey(active);
  if (runtime.activeMobilePreferences?.key === key)
    return runtime.activeMobilePreferences.owner;
  retireMobilePreferences();
  const owner = preferenceJournal(mobileStorageAdapter, {
    backendOrigin: active.backendBaseUrl,
    userId: active.id,
  });
  owner.activate();
  const binding = {
    key,
    owner,
    unsubscribe: owner.subscribe(() => {
      if (runtime.activeMobilePreferences === binding) {
        const snapshot = owner.getSnapshot();
        applySyncedPreferencesToSettingsStore(
          snapshot.preferences,
          snapshot.configuredKeys ?? [],
        );
      }
    }),
  };
  runtime.activeMobilePreferences = binding;
  return owner;
}

async function writeMobileSyncedPreferencesPatch(
  changes: Record<string, unknown>,
) {
  const syncableChanges = extractSyncableSettings(changes);
  if (Object.keys(syncableChanges).length === 0) return;
  const current = authService.captureLocalAdmissionGuard();
  const registry = await readMobileAccountRegistry();
  const active = getActiveMobileAccount(registry);
  if (!active || !current()) return;
  const owner = bindMobilePreferences(active);
  // Accept the edit after the existing journal's durable pending write, not a
  // server response. A direction reload must never race this local commit.
  await owner.update(syncableChanges);
  if (current()) {
    void owner.flush(preferencesApi).catch((error) => {
      reportMobileActionFailure(error, {
        operation: "settings.preferences.sync",
        severity: "warning",
      });
    });
  }
}

/** Local durability barrier only: an offline server cannot delay RTL reload. */
export async function waitForMobilePreferenceLocalWrites() {
  while (runtime.mobilePreferenceLocalWrites.size) {
    await Promise.all([...runtime.mobilePreferenceLocalWrites]);
  }
}

export async function hydrateMobilePreferencesFromCache() {
  const current = authService.captureLocalAdmissionGuard();
  const registry = await readMobileAccountRegistry();
  const active = getActiveMobileAccount(registry);
  if (!active || !current()) {
    return;
  }

  await bindMobilePreferences(active).hydrate();
}

async function refreshMobilePreferencesFromNetwork() {
  const current = authService.captureLocalAdmissionGuard();
  const registry = await readMobileAccountRegistry();
  const active = getActiveMobileAccount(registry);
  if (!active || !current()) {
    return;
  }

  const scopeKey = getMobileAccountScopeKey(active);
  const existing = runtime.mobilePreferencesRefreshPromises.get(scopeKey);
  if (existing) return existing;

  const owner = bindMobilePreferences(active);
  let refreshPromise: Promise<void>;
  refreshPromise = (async () => {
    try {
      await owner.refresh(preferencesApi);
      const preferences = owner.getSnapshot().preferences;
      if (
        runtime.activeMobilePreferences?.owner === owner &&
        preferences.explanationLocale === null
      ) {
        await owner.update({
          explanationLocale: ensureMobileInitialExplanationLocale(),
        });
        await owner.flush(preferencesApi);
      }
    } catch (error) {
      reportMobileActionFailure(error, {
        operation: "settings.preferences.refresh",
        severity: "warning",
      });
    }
  })().finally(() => {
    if (
      runtime.mobilePreferencesRefreshPromises.get(scopeKey) === refreshPromise
    ) {
      runtime.mobilePreferencesRefreshPromises.delete(scopeKey);
    }
  });
  runtime.mobilePreferencesRefreshPromises.set(scopeKey, refreshPromise);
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
  const generation = ++runtime.runtimeBindingGeneration;
  const fallbackApiBaseUrl = detectExpoApiBaseUrl();
  const registry = await readMobileAccountRegistry();
  if (runtime.disposed || generation !== runtime.runtimeBindingGeneration)
    return runtime.currentApiBaseUrl;
  const active = getActiveMobileAccount(registry);
  const resolvedApiBaseUrl = active
    ? normalizeBackendOrigin(active.backendBaseUrl)
    : resolveApiBaseUrlFromSettings(settings, fallbackApiBaseUrl);
  if (resolvedApiBaseUrl !== runtime.currentApiBaseUrl) {
    setApiBaseUrl(resolvedApiBaseUrl);
  }
  const scope = active ? createCacheScope(resolvedApiBaseUrl, active.id) : null;
  authService.setSessionScope(scope);
  bindPodcastPlaybackCacheOwner(scope);
  useAuthStore.getState()._bindSession(scope);
  return resolvedApiBaseUrl;
}

async function suspendMobileAuthRuntime() {
  // Start retiring account-bound owners before mutating the registry,
  // including same-backend account changes. UI/cache admission is withdrawn
  // synchronously, while the auth scope remains available until native release
  // facts and account-scoped cancellations have settled.
  const releaseLookup = holdNativeLookupProjection();
  try {
    runtime.runtimeBindingGeneration++;
    runtime.pendingVerifiedOwnerScope = null;
    retireMobilePreferences();
    const previousScopePromise = Promise.resolve()
      .then(() => getActiveMobilePersistenceScope())
      .catch(() => null);
    const stopActivePromise = mobileAudioOwnership.stopActive();
    bindPodcastPlaybackCacheOwner(null);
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
  } finally {
    releaseLookup();
  }
}

export async function initializeAuthRuntimeFromStorage(): Promise<string> {
  const fallbackApiBaseUrl = detectExpoApiBaseUrl();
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
  // Do not retire a committed canonical owner or a newer selected account.
  if (
    !attempt.createdNewAccount ||
    (await readMobileAccountRegistry()).activeAccountId !== attempt.accountId
  )
    return;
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
  if (runtime.initialized) {
    return;
  }
  runtime.initialized = true;
  retireNativeLookupProjection();

  // 1. Set storage adapter for auth tokens and store persistence
  authService.setStorage(runtime.tokenStorage);
  authService.setVerifiedAccountResolver(async ({ user, scope, isCurrent }) => {
    const resolvedScope = await resolveVerifiedAccountOwner(
      mobileStorageAdapter,
      scope,
      user,
      isCurrent,
    );
    return {
      scope: resolvedScope,
      onScopeBound: (current: () => boolean) => {
        if (!current()) throw new AuthRuntimeChangedError();
        // Retire pending routing before binding the one operation-owned epoch.
        // Preferences/network preparation resume only after user admission.
        retireNativeLookupProjection();
        runtime.runtimeBindingGeneration++;
        retireMobilePreferences();
        invalidateMobilePersistenceScopeCache();
        invalidateAuthenticatedSseHeader();
        getMobileClientCache().setScope(null);
        bindPodcastPlaybackCacheOwner(resolvedScope);
        runtime.pendingVerifiedOwnerScope = resolvedScope;
        useAuthStore.getState()._bindSession(resolvedScope);
      },
    };
  });
  authService.setRetainedLocalAccessEnabled(true);
  authService.setRequestHeadersProvider(() => ({
    "Accept-Language": getResolvedMobileUiLocale(),
  }));
  setStorageAdapter(mobileStorageAdapter);

  // The session lease, not a persisted Zustand user, enables protected reads.
  runtime.subscriptions.push(
    useAuthStore.subscribe((state) => {
      // A display-lease expiry is not logout: retained audiobook files keep their
      // already-bound native owner. Explicit account transitions call
      // suspendMobileAuthRuntime(), which revokes playback synchronously.
      if (state.user && state.sessionScope) {
        bindPodcastPlaybackCacheOwner(state.sessionScope);
      }
      const verificationOnly =
        state.user?.email_verification_required &&
        state.user.is_verified !== true;
      const activeScope =
        state.user &&
        (state.retainedLocalAccess ||
          (state.displayUntil && state.displayUntil > Date.now()))
          ? state.sessionScope
          : null;
      const admittedScope = verificationOnly ? null : activeScope;
      getMobileClientCache().setScope(admittedScope);
      setVerificationOnlyClientScope(
        verificationOnly && !state.retainedLocalAccess ? activeScope : null,
      );
      if (
        admittedScope &&
        admittedScope === runtime.pendingVerifiedOwnerScope
      ) {
        runtime.pendingVerifiedOwnerScope = null;
        // Finish owner-dependent preparation only after canonical admission.
        // Startup has no login-screen callback to refresh these bindings for it.
        void syncMobilePreferencesOnce().catch((error) => {
          reportMobileActionFailure(error, {
            operation: "settings.preferences.owner_rebind",
            severity: "warning",
          });
        });
        void refreshActiveNativePodcastSyncScopeId().catch((error) => {
          reportMobileActionFailure(error, {
            operation: "podcast.native_sync_scope.owner_rebind",
            severity: "warning",
          });
        });
        void warmAuthenticatedSseHeader();
      }
      if (STARTUP_TIMELINE_ENABLED && getMobileClientCache().getScope())
        markStartupPhase("auth-admitted");
    }),
  );
  runtime.subscriptions.push(
    authService.subscribeAccessToken((token) => {
      if (token !== null) return;
      retireNativeLookupProjection();
      if (authService.getTokenClearReason() === "expired") {
        void useAuthStore.getState().refreshUser();
        return;
      }
      const scope = authService.getSessionScope();
      void mobileAudioOwnership.stopActive();
      bindPodcastPlaybackCacheOwner(null);
      useAuthStore.getState()._clearSession();
      if (scope) void getMobileClientCache().invalidateScope(scope);
    }),
  );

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
      if (runtime.disposed) return;
      ensureMobileInitialExplanationLocale();
      runtime.settingsStoreUnsubscribe?.();
      runtime.backendSettingsKey = getBackendSettingsKey(
        useSettingsStore.getState(),
      );
      runtime.settingsStoreUnsubscribe = useSettingsStore.subscribe(
        (state, previousState) => {
          runtime.backendSettingsKey = shouldSyncApiBaseUrlForSettingsChange({
            previousBackendSettingsKey: runtime.backendSettingsKey,
            settings: state,
            syncApiBaseUrlFromRuntime: (nextSettings) => {
              void syncApiBaseUrlFromRuntime(nextSettings);
            },
          });
          if (runtime.applyingSyncedPreferences) {
            return;
          }
          const syncableChanges = getSyncableSettingsChanges(
            state as unknown as Record<string, unknown>,
            previousState as unknown as Record<string, unknown>,
          );
          if (Object.keys(syncableChanges).length > 0) {
            const write = writeMobileSyncedPreferencesPatch(syncableChanges);
            runtime.mobilePreferenceLocalWrites.add(write);
            void write
              .catch((error) => {
                reportMobileActionFailure(error, {
                  operation: "settings.preferences.save",
                  severity: "warning",
                });
              })
              .finally(() => runtime.mobilePreferenceLocalWrites.delete(write));
          }
        },
      );
      return syncApiBaseUrlFromRuntime();
    })
    .then(() => {
      if (runtime.disposed) return;
      // Own this once for the app, not once per shared-hook subscriber. A
      // failed startup read can then recover without signing in again.
      const subscription = AppState.addEventListener(
        "change",
        (nextAppState) => {
          if (nextAppState !== "active") return;
          void refreshMobilePreferencesFromNetwork().catch((error) => {
            reportMobileActionFailure(error, {
              operation: "settings.preferences.refresh",
              severity: "warning",
            });
          });
        },
      );
      runtime.subscriptions.push(() => subscription.remove());
      return syncMobilePreferencesOnce();
    })
    .then(() => !runtime.disposed && refreshActiveNativePodcastSyncScopeId())
    .then(() => !runtime.disposed && refreshActiveWordbookSnapshot())
    .then(() => !runtime.disposed && flushPendingPreviewDiagnostics())
    .catch(() => undefined);
}

export function getApiBaseUrl() {
  return runtime.currentApiBaseUrl;
}

/**
 * Set the API base URL for mobile
 */
export function setApiBaseUrl(url: string) {
  const normalizedUrl = normalizeApiBaseUrl(url);
  const changed = normalizedUrl !== runtime.currentApiBaseUrl;
  if (changed) retireNativeLookupProjection();
  runtime.currentApiBaseUrl = normalizedUrl;
  authService.setBaseUrl(normalizedUrl);
  if (changed) refreshNativeLookupProjection();
}

export function detectExpoApiBaseUrl() {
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
