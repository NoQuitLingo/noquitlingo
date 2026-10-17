import {
  authService,
  type AccountDeletionResult,
  type TokenStorage,
} from "@lumoralingo/api";
import { useAuthStore } from "@lumoralingo/store";
import {
  accountProfileMatchesScope,
  eraseAccountStorageKeys,
  forgetVerifiedAccountOwner,
  readAccountRegistry,
  removeAccountProfile,
} from "@lumoralingo/shared/accounts";
import { getLocalDataRuntime } from "@lumoralingo/shared/local-data";
import { getMobileClientCache } from "./mobileClientCache";
import { mobileMMKV, mobileStorageAsync } from "./mmkvStorage";
import { createMobilePodcastClipAudioStorage } from "./mobilePodcastClipAudio";
import { removeMobileAccountById } from "./platform-init";
import { audioService } from "../services/AudioService";
import { audiobookPlaybackService } from "../services/AudiobookPlaybackService";
import { audiobookDownloadService } from "../services/AudiobookDownloadService";
import { downloadService } from "../services/DownloadService";
import { purgePodcastClipUploadScope } from "../features/podcast/podcastClipUploadQueue";
import { eraseNativePodcastScope } from "./persistenceScope";
import {
  ackMedia3AudiobookProgressSnapshots,
  getPendingMedia3AudiobookProgressSnapshots,
} from "../features/podcast/media3Audio";

export async function eraseMobileAccount(
  scope: string,
  result: AccountDeletionResult,
  _capturedStorage: TokenStorage,
) {
  const [backend, profileId] = JSON.parse(scope) as [string, string];
  if (backend === "http://desktop.local" || profileId.startsWith("local:"))
    throw new Error("Not an online account");
  const cache = getMobileClientCache();
  if (authService.getSessionScope() === scope) {
    authService.setSessionScope(null);
    useAuthStore.getState()._clearSession();
    cache.setScope(null);
    await Promise.all([audioService.unload(), audiobookPlaybackService.stop()]);
  }
  const localData = getLocalDataRuntime(cache);
  if (!localData) throw new Error("Account storage unavailable");
  await localData.erase(scope);
  const rawScope = `account=${encodeURIComponent(profileId)}|backend=${encodeURIComponent(backend)}`;
  await purgePodcastClipUploadScope(scope);
  await audiobookDownloadService.purgeScope(rawScope);
  await downloadService.purgeScope(rawScope);
  await eraseNativePodcastScope(rawScope);
  const snapshots = (await getPendingMedia3AudiobookProgressSnapshots()).filter(
    (row) => row.syncScopeId === rawScope,
  );
  if (snapshots.length) {
    const results = await ackMedia3AudiobookProgressSnapshots(
      snapshots.map(({ bookId, snapshotSeq, syncScopeId }) => ({
        bookId,
        snapshotSeq,
        syncScopeId,
      })),
    );
    if (
      results.some(
        (row) => row.status !== "acked" && row.status !== "already_absent",
      )
    )
      throw new Error("Native cleanup is incomplete");
  }
  const clips = createMobilePodcastClipAudioStorage();
  const prefix = `${await clips.sha256(new TextEncoder().encode(scope))}-`;
  for (const key of await clips.files.list(prefix))
    await clips.files.remove(key);
  if (!(await cache.invalidateScope(scope)))
    throw new Error("Account cache cleanup failed");
  await eraseAccountStorageKeys(
    mobileStorageAsync,
    mobileMMKV.getAllKeys(),
    scope,
  );
  await authService.forgetCachedSession(scope, mobileStorageAsync);
  await forgetVerifiedAccountOwner(mobileStorageAsync, scope, result.user_id);
  const registry = await readAccountRegistry(mobileStorageAsync);
  if (
    !accountProfileMatchesScope(
      registry.accounts.find((row) => row.id === profileId),
      scope,
    )
  )
    return;
  if (registry.activeAccountId === profileId)
    await removeMobileAccountById(profileId);
  else await removeAccountProfile(profileId, mobileStorageAsync);
}
