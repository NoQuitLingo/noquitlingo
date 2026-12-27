import {
  authService,
  type AccountDeletionResult,
  type TokenStorage,
} from "@noquitlingo/api";
import {
  accountProfileMatchesScope,
  eraseAccountStorageKeys,
  forgetVerifiedAccountOwner,
  removeAccountProfile,
} from "@noquitlingo/shared/accounts";
import { getLocalDataRuntime } from "@noquitlingo/shared/local-data";
import { getWebClientCache } from "./webClientCache";
import { createWebPodcastClipAudioStorage } from "./webPodcastClipAudio";
import { removeAccountById } from "../api/auth";
import { readAccountRegistry } from "../auth/accountProfiles";
import { signalAudiobookOwnerRevocation } from "../services/audiobookOwnerFence";
import { retireActiveWebAudioOwner } from "../services/WebAudioOwnership";
import { audiobookOwnerScopeHash } from "../services/audiobookOwnerFence";
import { purgeDesktopExportedAudioIndex } from "../utils/desktopAudioLibrary";

/** Only known account-owned databases/stores. Opening an absent database aborts
 * creation; neither another account's records nor whole databases are removed. */
async function eraseIndexedDb(name: string, scope: string) {
  const db = await new Promise<IDBDatabase | null>((resolve, reject) => {
    const opening = indexedDB.open(name);
    let absent = false;
    opening.onupgradeneeded = () => {
      absent = true;
      opening.transaction?.abort();
    };
    opening.onerror = () =>
      absent ? resolve(null) : reject(new Error("Account storage unavailable"));
    opening.onblocked = () => reject(new Error("Account storage is busy"));
    opening.onsuccess = () => resolve(opening.result);
  });
  if (!db) return;
  try {
    const stores = Array.from(db.objectStoreNames);
    if (!stores.length) return;
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(stores, "readwrite", { durability: "strict" });
      tx.oncomplete = () => resolve();
      tx.onerror = tx.onabort = () =>
        reject(new Error("Account storage unavailable"));
      for (const name of stores) {
        const request = tx.objectStore(name).openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          let row = cursor.value;
          if (typeof row === "string") {
            try {
              row = JSON.parse(row);
            } catch {
              row = null;
            }
          }
          const key = cursor.primaryKey;
          if (
            row?.scope === scope ||
            row?.ownerScope === scope ||
            (typeof key === "string" &&
              (key.startsWith(`${scope}\u0000`) ||
                key.startsWith(
                  `podcast-clip-upload::${encodeURIComponent(scope)}:`,
                ) ||
                (key.startsWith("noquitlingo:page-bookmark:v1:") &&
                  row?.scope === scope)))
          )
            cursor.delete();
          cursor.continue();
        };
      }
    });
  } finally {
    db.close();
  }
}

export async function eraseWebAccount(
  scope: string,
  result: AccountDeletionResult,
  _capturedStorage: TokenStorage,
) {
  const [backend, profileId] = JSON.parse(scope) as [string, string];
  if (backend === "http://desktop.local" || profileId.startsWith("local:"))
    throw new Error("Not an online account");
  const cache = getWebClientCache();
  const selected = authService.getSessionScope() === scope;
  if (selected) {
    authService.setSessionScope(null);
    signalAudiobookOwnerRevocation(scope);
    retireActiveWebAudioOwner();
    cache.setScope(null);
  }
  const localData = getLocalDataRuntime(cache);
  if (!localData) throw new Error("Account storage unavailable");
  await localData.erase(scope);
  if (!(await cache.invalidateScope(scope)))
    throw new Error("Account cache cleanup failed");
  const clips = createWebPodcastClipAudioStorage();
  const prefix = `${await clips.sha256(new TextEncoder().encode(scope))}-`;
  for (const key of await clips.files.list(prefix))
    await clips.files.remove(key);
  await purgeDesktopExportedAudioIndex(scope);
  if (window.noQuitLingoDesktop) {
    if (
      !window.noQuitLingoDesktop.purgeAudiobookDownloadOwner ||
      !(await window.noQuitLingoDesktop.purgeAudiobookDownloadOwner({
        ownerScope: scope,
      }))
    )
      throw new Error("Update Desktop to finish account cleanup");
  }
  for (const database of [
    "noquitlingo-page-progress",
    "noquitlingo-podcast-clip-v1",
    "noquitlingo-audio-downloads-v1",
  ])
    await eraseIndexedDb(database, scope);
  if (typeof caches !== "undefined") {
    await caches.delete(`podcast-audio-cache::${encodeURIComponent(scope)}`);
    await caches.delete(
      `audiobook-covers-v1-${audiobookOwnerScopeHash(scope)}`,
    );
  }
  const storage = window.localStorage;
  const keys = Array.from({ length: storage.length }, (_, index) =>
    storage.key(index),
  ).filter((key): key is string => key !== null);
  await eraseAccountStorageKeys(storage, keys, scope);
  await authService.forgetCachedSession(scope, storage);
  await forgetVerifiedAccountOwner(storage, scope, result.user_id);
  // Re-read identity AFTER cleanup: a late A result cannot remove B's profile,
  // even when that profile ID was rebound to a different backend.
  const registry = readAccountRegistry();
  if (
    !accountProfileMatchesScope(
      registry.accounts.find((row) => row.id === profileId),
      scope,
    )
  )
    return;
  if (registry.activeAccountId === profileId) removeAccountById(profileId);
  else await removeAccountProfile(profileId, storage);
}
