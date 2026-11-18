import { initializeRenderers } from "../components/content";
import { initializeDesktopActivityPublisher } from "../currentActivity/desktopActivityPublisher";
import { installCurrentActivityProbeForE2E } from "../test/installCurrentActivityProbe";
import { initAnalyticsTracker } from "../utils/analyticsTracker";
import { initializeBrowserAssets } from "./browserAssets";

/** Loaded only for the browser/desktop app, after account base-URL binding and
 * before React mounts. Native PDF must not load unrelated renderer runtimes. */
export function initializeBrowserRuntime(): void {
  initializeBrowserAssets();
  initializeRenderers();
  initAnalyticsTracker();
  installCurrentActivityProbeForE2E();
  initializeDesktopActivityPublisher();
}
