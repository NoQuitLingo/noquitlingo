import { CLIENT_CACHE_LIMITS } from "./policies";
import type { CacheDomain } from "./types";

/** Canonical keys carry the domain even on a cold miss. Legacy opaque adapter
 * keys retain the conservative whole-scope fence. These are storage-internal
 * tombstone identities, never account identities or payload scopes. */
export function cacheKeyDomain(key: string): CacheDomain | null {
  try {
    const value: unknown = JSON.parse(key);
    return Array.isArray(value) &&
      typeof value[0] === "string" &&
      Object.prototype.hasOwnProperty.call(
        CLIENT_CACHE_LIMITS.domains,
        value[0],
      )
      ? (value[0] as CacheDomain)
      : null;
  } catch {
    return null;
  }
}
function domainScope(scope: string, domain: CacheDomain) {
  return `\0${JSON.stringify([scope, domain])}`;
}
export function cacheGenerationScope(scope: string, key: string) {
  const domain = cacheKeyDomain(key);
  return domain ? domainScope(scope, domain) : scope;
}
export function cacheInvalidationScopes(
  scope: string,
  domains?: readonly CacheDomain[],
) {
  const selected = new Set(
    domains ?? (Object.keys(CLIENT_CACHE_LIMITS.domains) as CacheDomain[]),
  );
  return [
    scope,
    ...Array.from(selected, (domain) => domainScope(scope, domain)),
  ];
}
