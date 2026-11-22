import type { UserProfile } from "./auth";

export const CACHED_SESSION_LEASE_MS = 24 * 60 * 60 * 1000;

export interface CachedSessionProfile {
  schema: 1;
  scope: string;
  verifiedAt: number;
  user: UserProfile;
}

export const cachedSessionKey = (scope: string) =>
  `auth_session_snapshot_v1:${encodeURIComponent(scope)}`;

/** Keep signed URLs and credentials out of the durable session projection. */
export function cacheableAvatarUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value, "https://profile.invalid");
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      url.search ||
      url.hash ||
      value.startsWith("//")
    )
      return null;
    return value;
  } catch {
    return null;
  }
}

export function tokenSubject(token: string | null): string | null {
  try {
    const payload = token?.split(".")[1];
    if (!payload) return null;
    const base64 = payload.replace(/-/g, "+").replace(/_/g, "/");
    const value: unknown = JSON.parse(
      globalThis.atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")),
    );
    const subject = (value as { sub?: unknown } | null)?.sub;
    return typeof subject === "string" && subject ? subject : null;
  } catch {
    return null;
  }
}

export function isCacheableSessionUser(user: unknown): user is UserProfile {
  if (!user || typeof user !== "object") return false;
  const value = user as UserProfile;
  return (
    typeof value.id === "string" &&
    value.id.length > 0 &&
    typeof value.email === "string" &&
    (value.username === null || typeof value.username === "string") &&
    (value.avatar_url === null || typeof value.avatar_url === "string") &&
    (value.role === "user" || value.role === "admin") &&
    value.is_active === true &&
    (value.is_verified === undefined ||
      typeof value.is_verified === "boolean") &&
    (value.email_verification_required === undefined ||
      typeof value.email_verification_required === "boolean") &&
    (value.passwordless_provider == null ||
      value.passwordless_provider === "apple" ||
      value.passwordless_provider === "google") &&
    typeof value.created_at === "string"
  );
}

/** The Python wire schema uses integer IDs; clients keep canonical string IDs.
 * Normalize only verified HTTP responses, never injected durable snapshots. */
export function normalizeSessionUser(user: unknown): UserProfile | null {
  if (!user || typeof user !== "object" || Array.isArray(user)) return null;
  const value = user as Record<string, unknown>;
  const normalized =
    typeof value.id === "number" &&
    Number.isSafeInteger(value.id) &&
    value.id > 0
      ? { ...value, id: String(value.id) }
      : value;
  return isCacheableSessionUser(normalized) ? normalized : null;
}

export function restoreCachedSession(
  raw: string | null,
  scope: string,
  token: string | null,
  now = Date.now(),
): CachedSessionProfile | null {
  if (!raw || raw.length > 16_384) return null;
  try {
    const snapshot = JSON.parse(raw) as CachedSessionProfile;
    if (
      snapshot.schema !== 1 ||
      snapshot.scope !== scope ||
      !Number.isFinite(snapshot.verifiedAt) ||
      snapshot.verifiedAt > now ||
      now - snapshot.verifiedAt >= CACHED_SESSION_LEASE_MS ||
      !isCacheableSessionUser(snapshot.user) ||
      cacheableAvatarUrl(snapshot.user.avatar_url) !==
        snapshot.user.avatar_url ||
      tokenSubject(token) !== snapshot.user.id
    )
      return null;
    return snapshot;
  } catch {
    return null;
  }
}
