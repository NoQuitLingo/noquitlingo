import { reloadAppAsync } from "expo";
import { Platform } from "react-native";
import { message } from "@lumoralingo/i18n";
import { useDownloadStore, usePodcastStore } from "@lumoralingo/store";
import { showNativeNotice } from "../../components/ui/nativeNotice";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { mobileStorage } from "../../lib/mmkvStorage";
import { getActiveMobilePersistenceScope } from "../../lib/persistenceScope";
import { audioService } from "../../services/AudioService";
import { mobileAudioOwnership } from "../../services/MobileAudioOwnership";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import { getScopedPodcastDownload } from "./downloadScope";

const STORAGE_KEY = "lumoralingo:podcast-direction-reload:v1";
const RELOAD_RECEIPT_TTL_MS = 60_000;

type RecoveryReceipt = NonNullable<
  ReturnType<typeof audioService.captureDownloadedPlaybackForLocaleReload>
> & { expiresAt: number };

export async function reloadWithDownloadedPodcastRecovery(reason?: string) {
  if (Platform.OS !== "android") return reloadAppAsync(reason);

  try {
    const sample = audioService.captureDownloadedPlaybackForLocaleReload();
    if (sample) {
      mobileStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          ...sample,
          expiresAt: Date.now() + RELOAD_RECEIPT_TTL_MS,
        }),
      );
    } else {
      mobileStorage.removeItem(STORAGE_KEY);
    }
  } catch (error) {
    // Playing audio is not required to apply the language preference.
    reportMobileActionFailure(error, {
      operation: "podcast.locale_reload.save_recovery",
      severity: "warning",
    });
  }

  try {
    await reloadAppAsync(reason);
  } catch (error) {
    mobileStorage.removeItem(STORAGE_KEY);
    throw error;
  }
}

export async function offerDownloadedPodcastReloadRecovery() {
  if (Platform.OS !== "android") return;
  const raw = mobileStorage.getItem(STORAGE_KEY);
  if (!raw) return;
  // Consume once, also on wrong-account boots. Never persist a media URI or
  // start playback just because an application launch found this receipt.
  mobileStorage.removeItem(STORAGE_KEY);

  const receipt = JSON.parse(raw) as RecoveryReceipt | null;
  if (
    !receipt ||
    !Number.isFinite(receipt.expiresAt) ||
    receipt.expiresAt <= Date.now() ||
    !Number.isSafeInteger(receipt.episodeId) ||
    receipt.episodeId <= 0 ||
    !Number.isFinite(receipt.positionSeconds) ||
    receipt.positionSeconds < 0
  )
    return;

  const cache = getMobileClientCache();
  const admission = cache.getAdmission();
  if (!admission.scope || admission.scope !== receipt.scope) return;
  const canResume = () =>
    cache.getAdmission() === admission &&
    !mobileAudioOwnership.getSnapshot() &&
    !usePodcastStore.getState().currentEpisode;
  const scope = await getActiveMobilePersistenceScope();
  if (scope.scopeId !== receipt.scopeId || !canResume()) return;
  const getDownload = () =>
    getScopedPodcastDownload(
      useDownloadStore.getState().downloads,
      receipt.episodeId,
      scope.scopeId,
    );
  if (!getDownload()) return;

  showNativeNotice({
    message: message("podcast:player.playbackInterruptedTitle"),
    tone: "warning",
    placement: "top",
    durationMs: 30_000,
    action: {
      label: message("podcast:player.resume"),
      onPress: () => {
        if (!canResume()) return;
        const download = getDownload();
        if (!download) return;
        void audioService
          .playEpisode(download.episode, receipt.positionSeconds)
          .catch((error) =>
            reportMobileActionFailure(error, {
              operation: "podcast.locale_reload.resume",
              severity: "warning",
            }),
          );
      },
    },
  });
}
