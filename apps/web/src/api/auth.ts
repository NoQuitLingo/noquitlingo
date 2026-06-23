import {
  authService,
  authFetch as sharedAuthFetch,
  apiGet as sharedApiGet,
  apiPost as sharedApiPost,
  apiPut as sharedApiPut,
  apiDelete as sharedApiDelete,
  apiPatch as sharedApiPatch,
  ApiError,
  type TokenStorage,
} from "@lumoralingo/api";
import { normalizeBackendOrigin } from "@lumoralingo/shared";
import {
  clearAccountToken,
  getActiveAccountBackendOrigin,
  migrateLegacySingleAccount,
  readAccountRegistry,
  removeAccountProfile,
  setAccountToken,
  setActiveAccount,
  syncLegacyTokenFromActiveAccount,
  LEGACY_ACCESS_TOKEN_KEY,
  LEGACY_REFRESH_TOKEN_KEY,
  LEGACY_TOKEN_EXPIRY_KEY,
} from "../auth/accountProfiles";

const USER_SETTINGS_STORAGE_KEY = "user_settings";
export const MOBILE_PDF_BACKEND_ORIGIN_STORAGE_KEY = "lumoralingo_mobile_pdf_backend_origin";
type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem">;

interface BackendOverrideSettingsLike {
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

function parseTokenExpiry(raw: string | null): number {
  const value = Number.parseInt(raw || "0", 10);
  return Number.isFinite(value) ? value : 0;
}

function createAccountAwareTokenStorage(storage: StorageLike): TokenStorage {
  return {
    getItem: (key: string) => {
      if (
        key !== LEGACY_ACCESS_TOKEN_KEY &&
        key !== LEGACY_TOKEN_EXPIRY_KEY &&
        key !== LEGACY_REFRESH_TOKEN_KEY
      ) {
        return storage.getItem(key);
      }

      const registry = readAccountRegistry(storage);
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
    setItem: (key: string, value: string) => {
      if (
        key !== LEGACY_ACCESS_TOKEN_KEY &&
        key !== LEGACY_TOKEN_EXPIRY_KEY &&
        key !== LEGACY_REFRESH_TOKEN_KEY
      ) {
        storage.setItem(key, value);
        return;
      }

      const registry = readAccountRegistry(storage);
      if (!registry.activeAccountId) {
        storage.setItem(key, value);
        return;
      }

      const previous = registry.tokensByAccountId[registry.activeAccountId] || {
        accessToken: "",
        tokenExpiry: 0,
        refreshToken: "",
      };

      if (key === LEGACY_ACCESS_TOKEN_KEY) {
        setAccountToken(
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
        setAccountToken(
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

      setAccountToken(
        registry.activeAccountId,
        {
          accessToken: previous.accessToken,
          tokenExpiry: parseTokenExpiry(value),
          refreshToken: previous.refreshToken,
        },
        storage,
      );
    },
    removeItem: (key: string) => {
      if (
        key !== LEGACY_ACCESS_TOKEN_KEY &&
        key !== LEGACY_TOKEN_EXPIRY_KEY &&
        key !== LEGACY_REFRESH_TOKEN_KEY
      ) {
        storage.removeItem(key);
        return;
      }

      const registry = readAccountRegistry(storage);
      if (!registry.activeAccountId) {
        storage.removeItem(key);
        return;
      }

      clearAccountToken(registry.activeAccountId, storage);
    },
  };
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

  try {
    const saved = resolvedStorage.getItem(USER_SETTINGS_STORAGE_KEY);
    if (!saved) {
      return "";
    }
    const parsed = JSON.parse(saved) as BackendOverrideSettingsLike;
    return getSettingsBackendOrigin(parsed);
  } catch {
    return "";
  }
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

export function initializeMobilePdfAuthFromStorage(storage?: StorageLike): string {
  const resolvedStorage = resolveStorage(storage);
  if (!resolvedStorage) return "";

  authService.setStorage(resolvedStorage);
  const rawOrigin = resolvedStorage.getItem(MOBILE_PDF_BACKEND_ORIGIN_STORAGE_KEY);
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

// Low-level fetch (for streaming, special cases)
export const authFetch = sharedAuthFetch;

// Convenience methods (recommended for most use cases)
export const apiGet = sharedApiGet;
export const apiPost = sharedApiPost;
export const apiPut = sharedApiPut;
export const apiDelete = sharedApiDelete;
export const apiPatch = sharedApiPatch;

// Error class
export { ApiError };
