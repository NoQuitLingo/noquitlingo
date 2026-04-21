import * as podcastApi from "../../api/podcast";
import { resolveBackendResourceUrl } from "../../utils/mediaUrl";
import type {
  ListeningSessionStartV2Response,
  ListeningSnapshotIngestV2Request,
  ListeningSnapshotIngestV2Response,
  ListeningSnapshotReason,
} from "../../api/podcast";

export interface PodcastSessionSnapshot {
  positionSeconds: number;
  playbackRate: number;
  isPlaying: boolean;
  isInteracting?: boolean;
  clientTsMs?: number;
}

interface PodcastSessionTrackerOptions {
  episodeId: number;
  listeningMode: "normal" | "intensive";
  getSnapshot: () => PodcastSessionSnapshot;
  onCommitted?: (response: ListeningSnapshotIngestV2Response) => void;
}

interface PodcastSessionTrackerApi {
  startListeningSessionV2: (
    episodeId: number,
    listeningMode: "normal" | "intensive",
  ) => Promise<ListeningSessionStartV2Response>;
  ingestListeningSessionV2: (
    payload: ListeningSnapshotIngestV2Request,
  ) => Promise<ListeningSnapshotIngestV2Response>;
  endListeningSessionV2: (
    payload: ListeningSnapshotIngestV2Request,
  ) => Promise<ListeningSnapshotIngestV2Response>;
}

const DEFAULT_HEARTBEAT_MS = 5000;

export class PodcastSessionTracker {
  private readonly episodeId: number;

  private readonly listeningMode: "normal" | "intensive";

  private readonly getSnapshot: () => PodcastSessionSnapshot;

  private readonly onCommitted?: (
    response: ListeningSnapshotIngestV2Response,
  ) => void;

  private readonly api: PodcastSessionTrackerApi;

  private sessionIdValue: number | null = null;

  private sessionTokenValue: string | null = null;

  private seq = 0;

  private heartbeatTimer: number | null = null;

  constructor(
    options: PodcastSessionTrackerOptions,
    api: PodcastSessionTrackerApi = {
      startListeningSessionV2: podcastApi.startListeningSessionV2,
      ingestListeningSessionV2: podcastApi.ingestListeningSessionV2,
      endListeningSessionV2: podcastApi.endListeningSessionV2,
    },
  ) {
    this.episodeId = options.episodeId;
    this.listeningMode = options.listeningMode;
    this.getSnapshot = options.getSnapshot;
    this.onCommitted = options.onCommitted;
    this.api = api;
  }

  get sessionId(): number | null {
    return this.sessionIdValue;
  }

  get sessionToken(): string | null {
    return this.sessionTokenValue;
  }

  get currentSeq(): number {
    return this.seq;
  }

  async start(): Promise<ListeningSessionStartV2Response> {
    const response = await this.api.startListeningSessionV2(
      this.episodeId,
      this.listeningMode,
    );
    this.sessionIdValue = response.session_id;
    this.sessionTokenValue = response.session_token;
    this.seq = 0;
    return response;
  }

  async ingest(
    reason: ListeningSnapshotReason,
    isFinished = false,
  ): Promise<ListeningSnapshotIngestV2Response | null> {
    const payload = this.buildPayload(reason, isFinished);
    if (!payload) return null;

    const response = await this.api.ingestListeningSessionV2(payload);
    this.onCommitted?.(response);
    return response;
  }

  async end(
    isFinished = false,
  ): Promise<ListeningSnapshotIngestV2Response | null> {
    this.stopHeartbeat();
    const payload = this.buildPayload("end", isFinished);
    if (!payload) return null;

    const response = await this.api.endListeningSessionV2(payload);
    this.onCommitted?.(response);
    this.sessionIdValue = null;
    this.sessionTokenValue = null;
    return response;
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
      if (!snapshot.isPlaying) return;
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

  private buildPayload(
    reason: ListeningSnapshotReason,
    isFinished: boolean,
  ): ListeningSnapshotIngestV2Request | null {
    if (!this.sessionIdValue || !this.sessionTokenValue) {
      return null;
    }

    const snapshot = this.getSnapshot();
    this.seq += 1;

    return {
      session_id: this.sessionIdValue,
      session_token: this.sessionTokenValue,
      seq: this.seq,
      client_ts_ms: snapshot.clientTsMs ?? Date.now(),
      position_seconds: snapshot.positionSeconds,
      playback_rate: snapshot.playbackRate,
      is_playing: snapshot.isPlaying,
      is_interacting: snapshot.isInteracting,
      reason,
      is_finished: isFinished,
    };
  }
}

export default PodcastSessionTracker;
