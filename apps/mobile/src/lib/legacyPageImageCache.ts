import { Image } from "expo-image";
import { runWithRequestDeadline } from "@lumoralingo/api";
import { mobileStorageAsync } from "./mmkvStorage";

const marker = "client-cache:expo-page-images:retired:v1";
let pending: Promise<void> | undefined;

/** One-time removal of Expo's app-private disposable image disk cache, which
 * previously held token-keyed page URLs. Never touches explicit downloads,
 * Media3 audio, new owned files, account credentials or the business database. */
export function removeLegacyPageImageCache(): Promise<void> {
  if (pending) return pending;
  pending = runWithRequestDeadline(async (signal) => {
    if ((await mobileStorageAsync.getItem(marker)) === "1") return;
    if (signal.aborted) return;
    // Android may return false when no Activity is available. Do not mark that
    // as a completed migration; the lazy storage opener can retry in foreground.
    if (!(await Image.clearDiskCache()))
      throw new Error("Image cache cleanup unavailable");
    if (!signal.aborted) await mobileStorageAsync.setItem(marker, "1");
  }, 5_000).finally(() => {
    pending = undefined;
  });
  return pending;
}
