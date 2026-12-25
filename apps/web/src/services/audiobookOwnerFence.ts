import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { removeAudiobookBackgroundTasksForOwner } from "@noquitlingo/shared/current-activity";

export function audiobookOwnerScopeHash(scope: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(scope))).slice(0, 24);
}

/**
 * Best-effort synchronous withdrawal signal used before auth runtime mutation.
 * Desktop receives the signal before the caller changes account scope;
 * durable binding changes remain owned by the normal async auth/logout flow.
 */
export function signalAudiobookOwnerRevocation(
  ownerScope: string | null,
): void {
  if (!ownerScope) return;
  removeAudiobookBackgroundTasksForOwner(ownerScope);
  if (typeof window === "undefined") return;
  void window.noQuitLingoDesktop
    ?.revokeAudiobookDownloadOwner?.({ ownerScope })
    .catch(() => undefined);
}
