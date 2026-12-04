import type { UserProfile } from "./auth";
import { cacheableAvatarUrl, isCacheableSessionUser } from "./cachedSession";

export interface RetainedLocalAccess {
  schema: 1;
  scope: string;
  verifiedAt: number;
  subject: string;
  user: UserProfile;
}
export const retainedLocalAccessKey = (scope: string) =>
  `auth_retained_access_v1:${encodeURIComponent(scope)}`;
/** This is a previously verified local binding, not an authenticated network
 * session. No token, role, subscription or entitlement can be restored from it. */
export function restoreRetainedLocalAccess(
  raw: string | null,
  scope: string,
): RetainedLocalAccess | null {
  if (!raw || raw.length > 16_384) return null;
  try {
    const row = JSON.parse(raw) as RetainedLocalAccess;
    if (
      row.schema !== 1 ||
      row.scope !== scope ||
      !Number.isFinite(row.verifiedAt) ||
      row.verifiedAt < 0 ||
      !isCacheableSessionUser(row.user) ||
      (row.user.email_verification_required && row.user.is_verified !== true)
    )
      return null;
    const identity: unknown = JSON.parse(scope);
    if (
      !Array.isArray(identity) ||
      identity.length !== 2 ||
      typeof identity[0] !== "string" ||
      typeof identity[1] !== "string" ||
      row.subject !== row.user.id
    )
      return null;
    return {
      schema: 1,
      scope,
      verifiedAt: row.verifiedAt,
      subject: row.subject,
      user: {
        id: row.user.id,
        email: row.user.email,
        username: row.user.username,
        avatar_url: cacheableAvatarUrl(row.user.avatar_url),
        role: "user",
        is_active: true,
        is_verified: row.user.is_verified,
        email_verification_required: row.user.email_verification_required,
        passwordless_provider: row.user.passwordless_provider,
        created_at: row.user.created_at,
      },
    };
  } catch {
    return null;
  }
}
