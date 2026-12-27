import {
  authService,
  type UserProfile,
  authFetch as sharedAuthFetch,
  apiGet as sharedApiGet,
  apiPost as sharedApiPost,
  apiPut as sharedApiPut,
  apiDelete as sharedApiDelete,
  apiPatch as sharedApiPatch,
  ApiError,
  AuthRuntimeChangedError,
  RequestTimeoutError,
} from "@noquitlingo/api";
import {
  createAccountAwareTokenStorage,
  createBackendResolver,
  normalizeBackendOrigin,
  resolveVerifiedAccountOwner,
} from "@noquitlingo/shared/accounts";
import { createCacheScope } from "@noquitlingo/shared/client-cache";
import { getWebClientCache } from "../lib/webClientCache";
import {
  getOfficialCloudApiOrigin,
  getRuntimeOrigin,
} from "../utils/runtimeOrigin";
import {
  readAccountRegistry,
  removeAccountProfile,
  setActiveAccount,
  syncLegacyTokenFromActiveAccount,
} from "../auth/accountProfiles";
import {
  getDesktopLocalProfile,
  getDesktopRuntimeInfo,
  isDesktopRuntime,
  loadDesktopSettingsSnapshot,
} from "../utils/desktopBridge";
import { getWebI18nRuntime } from "../i18n/webI18n";
import {
  getDesktopLocalAuthRuntime,
  setDesktopLocalAuthRuntime,
} from "../utils/desktopLocalAuthRuntime";
import { retireActiveWebAudioOwner } from "../services/WebAudioOwnership";
import { signalAudiobookOwnerRevocation } from "../services/audiobookOwnerFence";
import { createDesktopBackendTransport } from "./desktopBackend";

const desktopTransport =
  typeof window !== "undefined" && window.noQuitLingoDesktop?.bindBackend
    ? createDesktopBackendTransport(window.noQuitLingoDesktop.bindBackend)
    : null;
if (desktopTransport) authService.setBackendFetch(desktopTransport.fetch);

const USER_SETTINGS_STORAGE_KEY = "user_settings";
const LOCAL_PROFILE_ID_HEADER = "X-NoQuitLingo-Local-Profile-Id";
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const authScopeListeners = new Set<() => void>();
// Local profiles never read, refresh, overwrite, or clear saved remote credentials.
const localProfileTokenStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};
function bindLocalProfileTokenStorage() {
  authService.setVerifiedAccountResolver(null);
  authService.setStorage(localProfileTokenStorage);
  authService.setTokenRefreshOwner("host");
}
const accountTokenAdapters = new WeakMap<
  StorageLike,
  ReturnType<typeof createAccountAwareTokenStorage>
>();
function bindAccountTokenStorage(storage: StorageLike) {
  if (getDesktopLocalAuthRuntime() !== undefined) {
    bindLocalProfileTokenStorage();
    return;
  }
  authService.setTokenRefreshOwner("client");
  let adapter = accountTokenAdapters.get(storage);
  if (!adapter) {
    adapter = createAccountAwareTokenStorage(storage);
    accountTokenAdapters.set(storage, adapter);
  }
  authService.setStorage(adapter);
  authService.setVerifiedAccountResolver(async ({ user, scope, isCurrent }) => {
    const resolvedScope = await resolveVerifiedAccountOwner(
      storage,
      scope,
      user,
      isCurrent,
    );
    return {
      scope: resolvedScope,
      isSelected: () => {
        const registry = readAccountRegistry(storage);
        const account = registry.accounts.find(
          (item) => item.id === registry.activeAccountId,
        );
        return Boolean(
          account &&
          createCacheScope(account.backendBaseUrl, account.id) ===
            resolvedScope,
        );
      },
      onScopeBound: (current) => {
        if (!current()) throw new AuthRuntimeChangedError();
        signalAudiobookOwnerRevocation(scope);
        retireActiveWebAudioOwner();
        getWebClientCache().setScope(null);
        authScopeListeners.forEach((listener) => listener());
      },
    };
  });
}

export const getAuthSessionScope = () => authService.getSessionScope();
export const captureLocalAdmissionGuard =
  authService.captureLocalAdmissionGuard.bind(authService);
export function subscribeAuthSessionScope(listener: () => void) {
  authScopeListeners.add(listener);
  return () => {
    authScopeListeners.delete(listener);
  };
}

function bindAuthSessionScope(storage?: StorageLike): void {
  const localRuntime = getDesktopLocalAuthRuntime();
  const registry = readAccountRegistry(storage);
  const account = registry.accounts.find(
    (item) => item.id === registry.activeAccountId,
  );
  const localSubject = localRuntime ? `local:${localRuntime.profileId}` : null;
  const scope =
    localRuntime !== undefined
      ? localSubject
        ? createCacheScope("http://desktop.local", localSubject)
        : null
      : account
        ? createCacheScope(
            authService.getBaseUrl() || getRuntimeOrigin(),
            account.id,
          )
        : null;
  const previousScope = authService.getSessionScope();
  desktopTransport?.select(
    localRuntime === undefined ? authService.getBaseUrl() : null,
    scope !== previousScope,
  );
  if (scope === previousScope) return;
  signalAudiobookOwnerRevocation(previousScope);
  retireActiveWebAudioOwner();
  // AuthProvider enables the new scope only after verified/cached-lease admission.
  getWebClientCache().setScope(null);
  authService.setSessionScope(scope);
  if (scope && localSubject)
    authService.bindHostLocalSubject(scope, localSubject);
  authScopeListeners.forEach((listener) => listener());
}

/** Bind before publishing a local user. undefined restores account routing;
 * null retires local work immediately (including A -> B -> A completions). */
export async function bindDesktopLocalAuthProfile(
  profileId: string | null | undefined,
  storage?: StorageLike,
): Promise<void> {
  if (profileId === undefined) {
    if (getDesktopLocalAuthRuntime() === undefined) return;
    setDesktopLocalAuthRuntime(undefined);
    initializeAuthBaseUrlFromStorage(storage);
    return;
  }

  signalAudiobookOwnerRevocation(authService.getSessionScope());
  retireActiveWebAudioOwner();
  authService.invalidateRuntime();
  setDesktopLocalAuthRuntime(null);
  bindLocalProfileTokenStorage();
  authService.setBaseUrl("");
  getWebClientCache().setScope(null);
  bindAuthSessionScope(storage);
  if (!profileId) return;

  const current = authService.captureRuntimeGuard();
  const info = await getDesktopRuntimeInfo();
  if (!current()) throw new AuthRuntimeChangedError();
  const candidate = info?.localContentBaseUrl || info?.backendBaseUrl;
  if (
    !candidate ||
    !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(profileId) ||
    (info?.backendMode !== "managed" && info?.backendMode !== "sidecar")
  )
    throw new Error("desktop_local_auth_unavailable");
  const origin = normalizeBackendOrigin(candidate);
  const parsed = new URL(origin);
  if (
    !/^(http:|https:)$/.test(parsed.protocol) ||
    !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
  )
    throw new Error("desktop_local_auth_unavailable");
  setDesktopLocalAuthRuntime({ profileId, backendBaseUrl: origin });
  authService.setBaseUrl(origin);
  bindAuthSessionScope(storage);
}

export interface BackendOverrideSettingsLike {
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
}

function resolveStorage(storage?: StorageLike): StorageLike | null {
  if (storage) {
    return storage;
  }
  if (typeof window === "undefined") {
    return null;
  }
  return window.localStorage;
}

export function readStoredBackendOverrideSettings(
  storage?: StorageLike,
): Required<BackendOverrideSettingsLike> {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) {
    return { backendOverrideEnabled: false, backendBaseUrl: "" };
  }

  try {
    const raw = resolvedStorage.getItem(USER_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return { backendOverrideEnabled: false, backendBaseUrl: "" };
    }
    const parsed = JSON.parse(raw) as BackendOverrideSettingsLike;
    return {
      backendOverrideEnabled: Boolean(parsed.backendOverrideEnabled),
      backendBaseUrl:
        typeof parsed.backendBaseUrl === "string" ? parsed.backendBaseUrl : "",
    };
  } catch {
    return { backendOverrideEnabled: false, backendBaseUrl: "" };
  }
}

export function persistStoredBackendOverrideSettings(
  settings: Required<BackendOverrideSettingsLike>,
  storage?: StorageLike,
): void {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) {
    return;
  }

  let current: Record<string, unknown> = {};
  const currentRaw = resolvedStorage.getItem(USER_SETTINGS_STORAGE_KEY);
  if (currentRaw) {
    try {
      const parsed = JSON.parse(currentRaw) as unknown;
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        current = parsed as Record<string, unknown>;
      }
    } catch {
      current = {};
    }
  }

  resolvedStorage.setItem(
    USER_SETTINGS_STORAGE_KEY,
    JSON.stringify({
      ...current,
      backendOverrideEnabled: settings.backendOverrideEnabled,
      backendBaseUrl: settings.backendBaseUrl,
    }),
  );
}

function getActiveAccountBackendOriginFromStorage(
  storage?: StorageLike,
): string {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) {
    return "";
  }

  const registry = readAccountRegistry(resolvedStorage);
  const active = registry.accounts.find(
    (item) => item.id === registry.activeAccountId,
  );
  if (!active) return "";
  // Even an implicit v1 entry belongs to the pre-pilot renderer origin.
  // A malformed saved address must not fall through to the cloud setting.
  return normalizeBackendOrigin(
    active.backendBaseUrl.trim() || getRuntimeOrigin(),
  );
}

function getSettingsBackendOrigin(
  settings?: BackendOverrideSettingsLike | null,
): string {
  if (!settings?.backendOverrideEnabled) {
    return isDesktopRuntime() ? getOfficialCloudApiOrigin() : "";
  }

  const rawBaseUrl = settings.backendBaseUrl?.trim();
  if (!rawBaseUrl) {
    return "";
  }

  try {
    return normalizeBackendOrigin(rawBaseUrl);
  } catch {
    return "";
  }
}

export function getResolvedBackendOriginFromSettings(
  settings?: BackendOverrideSettingsLike | null,
  storage?: StorageLike,
): string {
  const localRuntime = getDesktopLocalAuthRuntime();
  if (localRuntime !== undefined) return localRuntime?.backendBaseUrl ?? "";
  const activeOrigin = getActiveAccountBackendOriginFromStorage(storage);
  if (activeOrigin) {
    return activeOrigin;
  }

  return getSettingsBackendOrigin(settings);
}

export function getResolvedBackendOriginFromStorage(
  storage?: StorageLike,
): string {
  const localRuntime = getDesktopLocalAuthRuntime();
  if (localRuntime !== undefined) return localRuntime?.backendBaseUrl ?? "";
  const resolvedStorage = resolveStorage(storage);
  const activeOrigin = getActiveAccountBackendOriginFromStorage(
    resolvedStorage || undefined,
  );
  if (activeOrigin) {
    return activeOrigin;
  }

  return getSettingsBackendOrigin(
    resolvedStorage ? readStoredBackendOverrideSettings(resolvedStorage) : null,
  );
}

export function initializeAuthBaseUrlFromSettings(
  settings?: BackendOverrideSettingsLike | null,
  storage?: StorageLike,
): string {
  if (getDesktopLocalAuthRuntime() !== undefined)
    bindLocalProfileTokenStorage();
  else authService.setTokenRefreshOwner("client");
  const targetOrigin = getResolvedBackendOriginFromSettings(settings, storage);
  authService.setBaseUrl(targetOrigin);
  if (storage && getDesktopLocalAuthRuntime() === undefined) {
    syncLegacyTokenFromActiveAccount(storage);
  }
  bindAuthSessionScope(storage);
  return targetOrigin;
}

export function initializeAuthBaseUrlFromStorage(
  storage?: StorageLike,
): string {
  const resolvedStorage = resolveStorage(storage);

  if (!resolvedStorage) {
    return initializeAuthBaseUrlFromSettings(null);
  }

  bindAccountTokenStorage(resolvedStorage);
  if (
    getDesktopLocalAuthRuntime() === undefined &&
    readAccountRegistry(resolvedStorage).activeAccountId
  ) {
    syncLegacyTokenFromActiveAccount(resolvedStorage);
  }

  const targetOrigin = getResolvedBackendOriginFromStorage(resolvedStorage);
  authService.setBaseUrl(targetOrigin);
  bindAuthSessionScope(resolvedStorage);
  return targetOrigin;
}

export function activateAccountById(
  accountId: string,
  storage?: StorageLike,
): string {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) {
    return "";
  }

  signalAudiobookOwnerRevocation(authService.getSessionScope());
  retireActiveWebAudioOwner();
  authService.invalidateRuntime();
  getWebClientCache().setScope(null);
  setActiveAccount(accountId, resolvedStorage);
  bindAccountTokenStorage(resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);
  const origin = getResolvedBackendOriginFromStorage(resolvedStorage);
  authService.setBaseUrl(origin);
  bindAuthSessionScope(resolvedStorage);
  return origin;
}

export function getAuthBaseUrl(): string {
  return authService.getBaseUrl();
}

export function removeAccountById(
  accountId: string,
  storage?: StorageLike,
): ReturnType<typeof readAccountRegistry> {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) {
    return readAccountRegistry();
  }

  const account = readAccountRegistry(resolvedStorage).accounts.find(
    (item) => item.id === accountId,
  );
  if (account) {
    const scope = createCacheScope(account.backendBaseUrl, account.id);
    // Only rebuildable read data/session metadata; explicit downloads and outboxes survive.
    void getWebClientCache().invalidateScope(scope);
    void authService
      .forgetCachedSession(scope, resolvedStorage)
      .catch(() => undefined);
  }
  if (readAccountRegistry(resolvedStorage).activeAccountId === accountId) {
    signalAudiobookOwnerRevocation(authService.getSessionScope());
    retireActiveWebAudioOwner();
    authService.invalidateRuntime();
  }
  const registry = removeAccountProfile(accountId, resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);
  const origin = getResolvedBackendOriginFromStorage(resolvedStorage);
  authService.setBaseUrl(origin);
  bindAuthSessionScope(resolvedStorage);
  return registry;
}

export async function checkRegistrationStatus(options: {
  origin: string;
  signal: AbortSignal;
}) {
  const { signal } = options;
  try {
    return await authService.checkRegistrationStatus(options);
  } catch (error) {
    const temporary =
      error instanceof TypeError ||
      error instanceof RequestTimeoutError ||
      (error instanceof ApiError &&
        (error.status === 408 || error.isServerError()));
    if (!isDesktopRuntime() || signal.aborted || !temporary) throw error;
  }

  // Retry this read once, never a registration or password submission. The
  // form aborts the old read (including this wait) when its server changes.
  await new Promise<void>((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, 650);
    signal.addEventListener("abort", finish, { once: true });
  });
  signal.throwIfAborted();
  return authService.checkRegistrationStatus(options);
}
export const getAccessToken = authService.getAccessToken.bind(authService);
export const setAccessToken = authService.setAccessToken.bind(authService);
export const clearTokens = authService.clearTokens.bind(authService);
export const isTokenExpired = authService.isTokenExpired.bind(authService);
export const register = authService.register.bind(authService);
export const login = authService.login.bind(authService);
export const refreshAccessToken =
  authService.refreshAccessToken.bind(authService);
export const logout = authService.logout.bind(authService);
export const getCurrentUser = authService.getCurrentUser.bind(authService);
export const getCurrentUserWithAdmission =
  authService.getCurrentUserWithAdmission.bind(authService);
export const getCachedCurrentUser =
  authService.getCachedCurrentUser.bind(authService);
export const subscribeAccessToken =
  authService.subscribeAccessToken.bind(authService);
export const changePassword = authService.changePassword.bind(authService);

export async function resolveAuthenticatedWebSocketUrl(
  path: string,
): Promise<string> {
  const current = authService.captureRuntimeGuard();
  const check = () => {
    if (!current() || getDesktopLocalAuthRuntime() === null)
      throw new AuthRuntimeChangedError();
  };
  check();
  // Resolve against the same admitted runtime as the credentials, not a
  // second snapshot of storage that might already name another account.
  if (!path.startsWith("/") || path.startsWith("//"))
    throw new Error("Expected a backend WebSocket path.");
  const resolver = createBackendResolver(
    getAuthBaseUrl() || getRuntimeOrigin(),
  );
  const socketUrl = new URL(resolver.resolveWsUrl(path));
  let token = await getAccessToken();
  check();
  if (token?.trim() && (await isTokenExpired())) {
    check();
    await refreshAccessToken();
    check();
    token = await getAccessToken();
  }
  check();
  if (token?.trim()) {
    socketUrl.searchParams.set("token", token);
    return socketUrl.toString();
  }

  const localHeaders = await getDesktopLocalProfileHeaders();
  check();
  const localProfileId = localHeaders[LOCAL_PROFILE_ID_HEADER]?.trim();
  if (localProfileId) {
    socketUrl.searchParams.set("local_profile_id", localProfileId);
    return socketUrl.toString();
  }
  throw new Error("Authentication is required.");
}

async function getDesktopLocalProfileHeaders(): Promise<
  Record<string, string>
> {
  const localRuntime = getDesktopLocalAuthRuntime();
  if (localRuntime === null) throw new AuthRuntimeChangedError();
  if (localRuntime)
    return { [LOCAL_PROFILE_ID_HEADER]: localRuntime.profileId };
  try {
    if (!isDesktopRuntime()) {
      return {};
    }
    const snapshot = await loadDesktopSettingsSnapshot();
    if (snapshot?.desktopRuntimeMode !== "local-only") {
      return {};
    }
    const runtimeInfo = await getDesktopRuntimeInfo();
    if (
      runtimeInfo?.backendMode !== "managed" &&
      runtimeInfo?.backendMode !== "sidecar"
    ) {
      return {};
    }
    const profile = await getDesktopLocalProfile();
    if (!profile?.localProfileId) {
      return {};
    }
    return { [LOCAL_PROFILE_ID_HEADER]: profile.localProfileId };
  } catch {
    return {};
  }
}

async function getWebRequestHeaders(): Promise<Record<string, string>> {
  const headers = await getDesktopLocalProfileHeaders();
  try {
    headers["Accept-Language"] = getWebI18nRuntime().locale;
  } catch {
    // Bootstrap requests can run before the locale runtime is ready.
  }
  return headers;
}

authService.setRequestHeadersProvider(getWebRequestHeaders);

export function uploadAvatar(
  formData: FormData,
  options: { signal?: AbortSignal } = {},
): Promise<UserProfile> {
  return authService.uploadAvatar(formData, options);
}

/** Avatar GETs must never accept provider URLs, credentials in URLs, or redirects. */
export async function fetchProtectedAvatar(
  path: string,
  options: { signal: AbortSignal },
): Promise<Response> {
  if (
    path.length !== 54 ||
    !/^\/api\/auth\/avatars\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(
      path,
    )
  ) {
    throw new Error("Invalid avatar path");
  }
  options.signal.throwIfAborted();
  // The shared transport captures its runtime BEFORE awaiting the installed Web
  // headers provider. Do not pre-await desktop headers and borrow a newer account.
  return sharedAuthFetch(path, {
    method: "GET",
    signal: options.signal,
    headers: { Accept: "image/webp" },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
  });
}

async function withDesktopLocalProfileHeader(
  options?: RequestInit,
): Promise<RequestInit> {
  const current = authService.captureRuntimeGuard();
  const localHeaders = await getDesktopLocalProfileHeaders();
  if (!current()) throw new AuthRuntimeChangedError();
  if (!Object.keys(localHeaders).length) {
    return options || {};
  }

  const headers = new Headers(options?.headers || {});
  for (const [key, value] of Object.entries(localHeaders)) {
    headers.set(key, value);
  }
  return { ...(options || {}), headers };
}

// Low-level fetch (for streaming, special cases)
export async function authFetch(
  url: string,
  options: RequestInit = {},
): Promise<Response> {
  return sharedAuthFetch(url, await withDesktopLocalProfileHeader(options));
}

// Convenience methods (recommended for most use cases)
export async function apiGet<T = any>(
  url: string,
  options?: RequestInit,
): Promise<T> {
  return sharedApiGet<T>(url, await withDesktopLocalProfileHeader(options));
}

export async function apiPost<T = any>(
  url: string,
  data?: unknown,
  options?: RequestInit,
): Promise<T> {
  return sharedApiPost<T>(
    url,
    data,
    await withDesktopLocalProfileHeader(options),
  );
}

export async function apiPut<T = any>(
  url: string,
  data?: unknown,
  options?: RequestInit,
): Promise<T> {
  return sharedApiPut<T>(
    url,
    data,
    await withDesktopLocalProfileHeader(options),
  );
}

export async function apiDelete<T = any>(
  url: string,
  options?: RequestInit,
): Promise<T> {
  return sharedApiDelete<T>(url, await withDesktopLocalProfileHeader(options));
}

export async function apiPatch<T = any>(
  url: string,
  data?: unknown,
  options?: RequestInit,
): Promise<T> {
  return sharedApiPatch<T>(
    url,
    data,
    await withDesktopLocalProfileHeader(options),
  );
}

// Error class
export { ApiError };
