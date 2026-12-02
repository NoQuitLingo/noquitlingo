import { authFetch } from "@lumoralingo/api";
import { navigationContinueResource } from "../../clientCache/resources/navigation";
import { podcastRecentResource } from "../../clientCache/resources/podcastRecent";
import type { LocalDataRuntime } from "../runtime";
import { snapshotLocalResource } from "../snapshot";

// These snapshots have locale-neutral identities. Desktop uses the variant
// that can include device-local items; browsers and native Mobile do not.
const continuePreview = (includeDeviceLocal: boolean) =>
  snapshotLocalResource(
    "navigation",
    navigationContinueResource(authFetch, {
      locale: "en-US",
      includeDeviceLocal,
    }),
  );
const continued = continuePreview(false);
const desktopContinued = continuePreview(true);
const recent = snapshotLocalResource(
  "podcast",
  podcastRecentResource(authFetch, "en-US"),
);

export function expirePodcastPositionPreviews(
  runtime: LocalDataRuntime,
  includeDeviceLocal = false,
) {
  runtime.expireResourceOnNextRead(
    includeDeviceLocal ? desktopContinued : continued,
  );
  runtime.expireResourceOnNextRead(recent);
}
