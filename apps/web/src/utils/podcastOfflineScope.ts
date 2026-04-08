import {
  LEGACY_ACCESS_TOKEN_KEY,
  USER_SETTINGS_STORAGE_KEY,
  getActiveAccountBackendOrigin,
  readAccountRegistry,
} from "../auth/accountProfiles";

type PodcastOfflineScope = {
  backendOrigin: string;
  userKey: string;
  scopeId: string;
  scopeHash: string;
};

function resolveWindowOrigin(): string {
  if (typeof window === "undefined") {
    return "";
  }
  return window.location.origin || "";
}

function normalizeOrigin(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }

  try {
    const url = new URL(trimmed);
    return url.origin;
  } catch {
    return "";
  }
}

function resolveBackendOrigin(): string {
  const fallbackOrigin = resolveWindowOrigin();
  if (typeof localStorage === "undefined") {
    return fallbackOrigin;
  }

  const accountBoundOrigin = normalizeOrigin(
    getActiveAccountBackendOrigin(localStorage),
  );
  if (accountBoundOrigin) {
    return accountBoundOrigin;
  }

  try {
    const rawSettings = localStorage.getItem(USER_SETTINGS_STORAGE_KEY);
    if (!rawSettings) {
      return fallbackOrigin;
    }

    const parsed = JSON.parse(rawSettings) as {
      backendOverrideEnabled?: boolean;
      backendBaseUrl?: string;
    };
    if (!parsed.backendOverrideEnabled || !parsed.backendBaseUrl) {
      return fallbackOrigin;
    }

    return normalizeOrigin(parsed.backendBaseUrl) || fallbackOrigin;
  } catch {
    return fallbackOrigin;
  }
}

function resolveScopedAccessToken(): string {
  if (typeof localStorage === "undefined") {
    return "";
  }

  const registry = readAccountRegistry(localStorage);
  if (registry.activeAccountId) {
    const scopedToken =
      registry.tokensByAccountId[
        registry.activeAccountId
      ]?.accessToken?.trim() || "";
    if (scopedToken) {
      return scopedToken;
    }
  }

  return localStorage.getItem(LEGACY_ACCESS_TOKEN_KEY)?.trim() || "";
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length < 2) {
    return null;
  }

  try {
    const payload = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const padding = "=".repeat((4 - (payload.length % 4)) % 4);
    const decoded = atob(`${payload}${padding}`);
    return JSON.parse(decoded) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function sanitizeScopeFragment(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return "";
  }
  return trimmed.slice(0, 120);
}

function resolveUserScopeKey(): string {
  if (typeof localStorage === "undefined") {
    return "anon";
  }

  try {
    const token = resolveScopedAccessToken();
    if (!token) {
      return "anon";
    }

    const payload = decodeJwtPayload(token);
    if (!payload) {
      return "anon";
    }

    const sub = typeof payload.sub === "string" ? payload.sub : "";
    const email = typeof payload.email === "string" ? payload.email : "";
    const fallback =
      typeof payload.username === "string" ? payload.username : "";
    return sanitizeScopeFragment(sub || email || fallback) || "anon";
  } catch {
    return "anon";
  }
}

function hashScope(value: string): string {
  let hash = 2166136261;
  for (let i = 0; i < value.length; i += 1) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export function getPodcastOfflineScope(): PodcastOfflineScope {
  const backendOrigin = resolveBackendOrigin() || "origin:default";
  const userKey = resolveUserScopeKey();
  const scopeId = `${backendOrigin}::${userKey}`;
  return {
    backendOrigin,
    userKey,
    scopeId,
    scopeHash: hashScope(scopeId),
  };
}

export function buildScopedStorageKey(baseKey: string): string {
  const { scopeHash } = getPodcastOfflineScope();
  return `${baseKey}::${scopeHash}`;
}

export function buildScopedCacheName(baseCacheName: string): string {
  const { scopeHash } = getPodcastOfflineScope();
  return `${baseCacheName}::${scopeHash}`;
}

export function buildScopedCacheKey(rawKey: string): string {
  const normalized = rawKey.trim();
  if (!normalized) {
    return "";
  }

  // Cache name already carries backend/user scope.
  // Keep cache request keys URL-compatible so Cache API accepts them.
  return normalized;
}
