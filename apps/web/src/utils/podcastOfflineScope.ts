import { authService, AuthRuntimeChangedError } from "@noquitlingo/api";

/** Use the runtime owner, not JWT claims or an origin-only/32-bit identity. */
export function buildScopedStorageKey(baseKey: string): string {
  const scope = authService.getSessionScope();
  if (!scope) throw new AuthRuntimeChangedError();
  return `${baseKey}::${encodeURIComponent(scope)}`;
}

export function buildScopedCacheName(baseCacheName: string): string {
  return buildScopedStorageKey(baseCacheName);
}

export function buildScopedCacheKey(rawKey: string): string {
  // Cache containers carry the full backend/account identity. Request keys must
  // remain URL-compatible for Cache API; provider URLs are transport-only inputs.
  return rawKey.trim();
}
