import { authFetch } from "@lumoralingo/api";
import {
  navigationContinueResource,
  type NavigationRequest,
} from "../../clientCache/resources/navigation";
import { podcastRecentResource } from "../../clientCache/resources/podcastRecent";
import type { LocalDataRuntime } from "../runtime";
import { snapshotLocalResource } from "../snapshot";

// Resolving snapshot identities must not require the auth transport at import.
const previewRequest: NavigationRequest = (path, init) => authFetch(path, init);

// These snapshots have locale-neutral identities. Desktop uses the variant
// that can include device-local items; browsers and native Mobile do not.
const continuePreview = (includeDeviceLocal: boolean) =>
  snapshotLocalResource(
    "navigation",
    navigationContinueResource(previewRequest, {
      locale: "en-US",
      includeDeviceLocal,
    }),
  );
const continued = continuePreview(false);
const desktopContinued = continuePreview(true);
export function podcastRecentlyPlayedLocalResource(request: NavigationRequest) {
  return snapshotLocalResource(
    "podcast",
    podcastRecentResource(request, "en-US"),
  );
}
const recent = podcastRecentlyPlayedLocalResource(previewRequest);

export function expirePodcastPositionPreviews(
  runtime: LocalDataRuntime,
  includeDeviceLocal = false,
) {
  runtime.expireResourceOnNextRead(
    includeDeviceLocal ? desktopContinued : continued,
  );
  runtime.expireResourceOnNextRead(recent);
}

/** A confirmed finish needs fresh history, not a read that began before it. */
export async function refreshPodcastRecentlyPlayedAfterCompletion(
  runtime: LocalDataRuntime,
  request: NavigationRequest,
  isCurrent: () => boolean,
) {
  const resource = podcastRecentlyPlayedLocalResource(request);
  await runtime.requestResourceRefresh(resource)?.catch(() => undefined);
  if (isCurrent() && runtime.canSynchronize())
    await runtime.synchronize(resource, true);
}
