import { ApiError, type TokenStorage } from "@noquitlingo/api";
import { createCacheScope } from "../clientCache/identity";

/** A saved profile may have been rebound to a different backend during cleanup. */
export function accountProfileMatchesScope(
  profile: { id: string; backendBaseUrl: string } | undefined,
  scope: string,
): boolean {
  return (
    !!profile && createCacheScope(profile.backendBaseUrl, profile.id) === scope
  );
}

/** Exact, reviewed delegated-owner keys. Never substring-match an email, backend
 * or profile ID; unrelated profiles can share any one of those values. */
export function accountStorageKeyMatches(key: string, scope: string): boolean {
  const [backend, profile] = JSON.parse(scope) as [string, string];
  if (
    createCacheScope(backend, profile) !== scope ||
    backend === "http://desktop.local"
  )
    return false;
  const enc = encodeURIComponent;
  const reading = `${enc(profile)}:${enc(backend)}:`;
  if (
    ["content-progress-pending", "reading-bookmark"].some((name) =>
      key.startsWith(`lumoralingo:${name}:v1:${reading}`),
    )
  )
    return true;
  if (
    ["synced_preferences", "synced_preferences_pending"].some((name) =>
      key.startsWith(`${name}:${enc(backend)}:${enc(profile)}:`),
    )
  )
    return true;
  if (
    [
      "auth_session_snapshot_v1:",
      "auth_retained_access_v1:",
      "auth_account_revocation_proof_v1:",
    ].some((prefix) => key === prefix + enc(scope))
  )
    return true;
  const rawScope = `account=${enc(profile)}|backend=${enc(backend)}`;
  if (
    key.endsWith(`::${enc(scope)}`) ||
    key.endsWith(`::${enc(rawScope)}`) ||
    key === `live-assistant-enabled:v1:${scope}` ||
    key === `live-assistant-text-chat:v1:${scope}` ||
    key === `live-assistant-tools:v1:${scope}` ||
    key === `podcast-clip-upload-outbox:v1:${scope}`
  )
    return true;
  const page = "lumoralingo:page-bookmark:v1:";
  if (key.startsWith(page)) {
    try {
      return JSON.parse(key.slice(page.length))[0] === scope;
    } catch {
      return false;
    }
  }
  return false;
}

export async function eraseAccountStorageKeys(
  storage: TokenStorage,
  keys: readonly string[],
  scope: string,
) {
  for (const key of keys)
    if (accountStorageKeyMatches(key, scope)) await storage.removeItem(key);
}

export function accountDeletionErrorKey(error: unknown) {
  if (error instanceof ApiError) {
    if (error.code === "account.deletion.password")
      return "auth:account.delete.passwordIncorrect" as const;
    if (error.code === "account.deletion.last.admin")
      return "auth:account.delete.lastAdmin" as const;
  }
  // A timeout may happen AFTER commitment. Never promise the account is unchanged.
  return "auth:account.delete.failure" as const;
}
