import * as podcastApi from "../../api/podcast";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import {
  PodcastSessionTrackerCore,
  type PodcastSessionSnapshot,
  type PodcastSessionTrackerApi,
  type PodcastSessionTrackerOptions,
} from "@lumoralingo/shared";

export type { PodcastSessionSnapshot };

const DEFAULT_HEARTBEAT_MS = 5000;

export class PodcastSessionTracker extends PodcastSessionTrackerCore {
  private heartbeatTimer: number | null = null;

  constructor(
    options: PodcastSessionTrackerOptions,
    api: PodcastSessionTrackerApi = {
      startListeningSessionV2: podcastApi.startListeningSessionV2,
      ingestListeningSessionV2: podcastApi.ingestListeningSessionV2,
      endListeningSessionV2: podcastApi.endListeningSessionV2,
    },
  ) {
    super(options, api);
  }

  async end(
    isFinished = false,
  ): ReturnType<PodcastSessionTrackerCore["end"]> {
    this.stopHeartbeat();
    return super.end(isFinished);
  }

  sendBeacon(reason: "hidden" | "pagehide", isFinished = false): boolean {
    const payload = this.buildPayload(reason, isFinished);
    if (!payload) return false;
    if (
      typeof navigator === "undefined" ||
      typeof navigator.sendBeacon !== "function"
    ) {
      return false;
    }

    const body = new Blob([JSON.stringify(payload)], {
      type: "application/json",
    });

    return navigator.sendBeacon(
      resolveBackendResourceUrl("/api/podcast/session/ingest-v2", {
        accessTokenFallback: "never",
      }),
      body,
    );
  }

  startHeartbeat(intervalMs = DEFAULT_HEARTBEAT_MS) {
    this.stopHeartbeat();
    this.heartbeatTimer = window.setInterval(() => {
      const snapshot = this.getSnapshot();
      if (!snapshot.isPlaying && !this.isInteractionActive()) return;
      void this.ingest("heartbeat").catch((error) => {
        console.warn("[PodcastSessionTracker] heartbeat ingest failed:", error);
      });
    }, intervalMs);
  }

  stopHeartbeat() {
    if (this.heartbeatTimer == null) return;
    window.clearInterval(this.heartbeatTimer);
    this.heartbeatTimer = null;
  }

  dispose() {
    this.stopHeartbeat();
  }

}

export default PodcastSessionTracker;
