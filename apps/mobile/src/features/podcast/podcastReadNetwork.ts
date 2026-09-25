import { onlineManager } from "@tanstack/react-query";
import { CacheReadError } from "@lumoralingo/shared/client-cache";

/** Query must run offline to restore disk; only its network phase needs connectivity. */
export function loadOnlinePodcastPreview<T>(
  load: () => Promise<T>,
): Promise<T> {
  if (!onlineManager.isOnline())
    return Promise.reject(new CacheReadError("unavailable"));
  return load();
}
