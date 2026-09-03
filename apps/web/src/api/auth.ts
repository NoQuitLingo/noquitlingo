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
} from "@lumoralingo/api";
import {
  createAccountAwareTokenStorage,
  normalizeBackendOrigin,
} from "@lumoralingo/shared";
import {
  getActiveAccountBackendOrigin,
  migrateLegacySingleAccount,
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
import { resolveWsUrl } from "../utils/backendEndpoint";
import { getWebI18nRuntime } from "../i18n/webI18n";

const USER_SETTINGS_STORAGE_KEY = "user_settings";
export const MOBILE_PDF_BACKEND_ORIGIN_STORAGE_KEY =
  "lumoralingo_mobile_pdf_backend_origin";
const LOCAL_PROFILE_ID_HEADER = "X-Lumora-Local-Profile-Id";
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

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

  const activeOrigin = getActiveAccountBackendOrigin(resolvedStorage);
  if (!activeOrigin) {
    return "";
  }

  try {
    return normalizeBackendOrigin(activeOrigin);
  } catch {
    return "";
  }
}

function getSettingsBackendOrigin(
  settings?: BackendOverrideSettingsLike | null,
): string {
  if (!settings?.backendOverrideEnabled) {
    return "";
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
  const activeOrigin = getActiveAccountBackendOriginFromStorage(storage);
  if (activeOrigin) {
    return activeOrigin;
  }

  return getSettingsBackendOrigin(settings);
}

export function getResolvedBackendOriginFromStorage(
  storage?: StorageLike,
): string {
  const resolvedStorage = resolveStorage(storage);
  const activeOrigin = getActiveAccountBackendOriginFromStorage(
    resolvedStorage || undefined,
  );
  if (activeOrigin) {
    return activeOrigin;
  }

  if (!resolvedStorage) {
    return "";
  }

  return getSettingsBackendOrigin(
    readStoredBackendOverrideSettings(resolvedStorage),
  );
}

export function initializeAuthBaseUrlFromSettings(
  settings?: BackendOverrideSettingsLike | null,
  storage?: StorageLike,
): string {
  const targetOrigin = getResolvedBackendOriginFromSettings(settings, storage);
  authService.setBaseUrl(targetOrigin);
  if (storage) {
    syncLegacyTokenFromActiveAccount(storage);
  }
  return targetOrigin;
}

export function initializeAuthBaseUrlFromStorage(
  storage?: StorageLike,
): string {
  const resolvedStorage = resolveStorage(storage);

  if (!resolvedStorage) {
    return initializeAuthBaseUrlFromSettings(null);
  }

  authService.setStorage(createAccountAwareTokenStorage(resolvedStorage));
  migrateLegacySingleAccount(resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);

  const targetOrigin = getResolvedBackendOriginFromStorage(resolvedStorage);
  authService.setBaseUrl(targetOrigin);
  return targetOrigin;
}

export function initializeMobilePdfAuthFromStorage(
  storage?: StorageLike,
): string {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) return "";

  authService.setStorage(resolvedStorage);
  const rawOrigin = resolvedStorage.getItem(
    MOBILE_PDF_BACKEND_ORIGIN_STORAGE_KEY,
  );
  if (!rawOrigin) {
    authService.setBaseUrl("");
    return "";
  }

  if (typeof window !== "undefined" && window.location.port === "5173") {
    authService.setBaseUrl("");
    return "";
  }

  try {
    const origin = normalizeBackendOrigin(rawOrigin);
    authService.setBaseUrl(origin);
    return origin;
  } catch {
    authService.setBaseUrl("");
    return "";
  }
}

export async function applyMobilePdfAuthToken({
  accessToken,
  baseUrl,
  expiresIn = 60 * 60,
  storage,
}: {
  accessToken: string | null;
  baseUrl: string;
  expiresIn?: number;
  storage?: StorageLike;
}): Promise<string> {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) return "";

  resolvedStorage.setItem(MOBILE_PDF_BACKEND_ORIGIN_STORAGE_KEY, baseUrl);
  const targetOrigin = initializeMobilePdfAuthFromStorage(resolvedStorage);
  if (accessToken) await authService.setAccessToken(accessToken, expiresIn);
  else await authService.clearTokens();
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

  setActiveAccount(accountId, resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);
  const origin = getResolvedBackendOriginFromStorage(resolvedStorage);
  authService.setBaseUrl(origin);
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

  const registry = removeAccountProfile(accountId, resolvedStorage);
  syncLegacyTokenFromActiveAccount(resolvedStorage);
  const origin = getResolvedBackendOriginFromStorage(resolvedStorage);
  authService.setBaseUrl(origin);
  return registry;
}

export const checkRegistrationStatus =
  authService.checkRegistrationStatus.bind(authService);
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
export const changePassword = authService.changePassword.bind(authService);

export async function resolveAuthenticatedWebSocketUrl(
  path: string,
): Promise<string> {
  let token = await getAccessToken();
  if (token?.trim() && (await isTokenExpired())) {
    await refreshAccessToken();
    token = await getAccessToken();
  }
  const socketUrl = new URL(resolveWsUrl(path));
  if (token?.trim()) {
    socketUrl.searchParams.set("token", token);
    return socketUrl.toString();
  }

  const localHeaders = await getDesktopLocalProfileHeaders();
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

export function uploadAvatar(formData: FormData): Promise<UserProfile> {
  return authService.uploadAvatar(formData);
}

async function withDesktopLocalProfileHeader(
  options?: RequestInit,
): Promise<RequestInit> {
  const localHeaders = await getDesktopLocalProfileHeaders();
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
