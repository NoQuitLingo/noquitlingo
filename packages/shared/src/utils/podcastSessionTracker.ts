import {
  authService,
  type PodcastSessionIdentity,
  type ListeningSnapshotIngestV2Response,
} from "@noquitlingo/api";

export type PodcastListeningMode = "normal" | "intensive";

export const PODCAST_SESSION_HEARTBEAT_MS = 15_000;

export type PodcastEpisodeProgressFilter = "all" | "unfinished" | "finished";

export interface PodcastPlaybackSourceOrder {
  progress_filter?: PodcastEpisodeProgressFilter;
  query?: string;
}

export type PodcastPlaybackContext = { orderMode?: "ordered" | "shuffle" } & (
  | { mode: "single"; sourceName?: string }
  | {
      mode: "channel";
      feedId: number;
      feedTitle?: string;
      sourceName?: string;
      sourceOrder?: PodcastPlaybackSourceOrder;
    }
  | {
      mode: "playlist";
      playlistId: string;
      playlistName?: string;
      sourceName?: string;
      sourceOrder?: PodcastPlaybackSourceOrder;
    }
);

export type PodcastListeningSnapshotReason =
  "heartbeat" | "pause" | "hidden" | "pagehide" | "end" | "manual";

export interface PodcastListeningSessionStartV2Response {
  session_id: PodcastSessionIdentity;
  session_token: string | null;
  tracking_version: number;
  started_at: string;
}

export interface PodcastListeningSnapshotIngestV2Request {
  session_id: PodcastSessionIdentity;
  session_token?: string | null;
  seq: number;
  client_ts_ms: number;
  position_seconds: number;
  playback_rate: number;
  is_playing: boolean;
  is_interacting?: boolean;
  reason: PodcastListeningSnapshotReason;
  is_finished?: boolean;
}

export type PodcastListeningSnapshotIngestV2Response =
  ListeningSnapshotIngestV2Response;

export interface PodcastSessionSnapshot {
  positionSeconds: number;
  playbackRate: number;
  isPlaying: boolean;
  isInteracting?: boolean;
  clientTsMs?: number;
}

const isMissingPodcastSessionError = (error: unknown): boolean => {
  if (!error || typeof error !== "object") {
    return false;
  }
  const candidate = error as {
    status?: unknown;
    message?: unknown;
    details?: unknown;
  };
  if (candidate.status !== 404) {
    return false;
  }
  const values = [candidate.message, candidate.details]
    .filter((value): value is string => typeof value === "string")
    .map((value) => value.toLowerCase());
  return values.some((value) => value.includes("session not found"));
};

export interface PodcastSessionTrackerOptions {
  episodeId: number;
  listeningMode: PodcastListeningMode;
  playbackContext?: PodcastPlaybackContext;
  getSnapshot: () => PodcastSessionSnapshot;
  onCommitted?: (response: PodcastListeningSnapshotIngestV2Response) => void;
  interactionIdleMs?: number;
}

export interface PodcastSessionTrackerApi {
  startListeningSessionV2: (
    episodeId: number,
    listeningMode: PodcastListeningMode,
    playbackContext?: PodcastPlaybackContext,
  ) => Promise<PodcastListeningSessionStartV2Response>;
  ingestListeningSessionV2: (
    payload: PodcastListeningSnapshotIngestV2Request,
  ) => Promise<PodcastListeningSnapshotIngestV2Response>;
  endListeningSessionV2: (
    payload: PodcastListeningSnapshotIngestV2Request,
  ) => Promise<PodcastListeningSnapshotIngestV2Response>;
}

export class PodcastSessionTrackerCore {
  static readonly DEFAULT_INTERACTION_IDLE_MS = 30_000;

  private readonly episodeId: number;
  private readonly listeningMode: PodcastListeningMode;
  private readonly playbackContext?: PodcastPlaybackContext;
  protected readonly getSnapshot: () => PodcastSessionSnapshot;
  private readonly interactionIdleMs: number;
  private readonly onCommitted?: (
    response: PodcastListeningSnapshotIngestV2Response,
  ) => void;
  private readonly api: PodcastSessionTrackerApi;

  private sessionIdValue: PodcastSessionIdentity | null = null;
  private sessionTokenValue: string | null = null;
  private seq = 0;
  private readonly isCurrent = authService.captureRuntimeGuard();
  private interactionActiveUntilMs = 0;

  constructor(
    options: PodcastSessionTrackerOptions,
    api: PodcastSessionTrackerApi,
  ) {
    this.episodeId = options.episodeId;
    this.listeningMode = options.listeningMode;
    this.playbackContext = options.playbackContext;
    this.getSnapshot = options.getSnapshot;
    this.interactionIdleMs =
      options.interactionIdleMs ??
      PodcastSessionTrackerCore.DEFAULT_INTERACTION_IDLE_MS;
    this.onCommitted = options.onCommitted;
    this.api = api;
  }

  get sessionId(): PodcastSessionIdentity | null {
    return this.sessionIdValue;
  }

  get sessionToken(): string | null {
    return this.sessionTokenValue;
  }

  get currentSeq(): number {
    return this.seq;
  }

  async start(): Promise<PodcastListeningSessionStartV2Response> {
    const response = this.playbackContext
      ? await this.api.startListeningSessionV2(
          this.episodeId,
          this.listeningMode,
          this.playbackContext,
        )
      : await this.api.startListeningSessionV2(
          this.episodeId,
          this.listeningMode,
        );
    if (!this.isCurrent()) throw new Error("Podcast session retired");
    this.sessionIdValue = response.session_id;
    this.sessionTokenValue = response.session_token;
    this.seq = 0;
    return response;
  }

  async ingest(
    reason: PodcastListeningSnapshotReason,
    isFinished = false,
  ): Promise<PodcastListeningSnapshotIngestV2Response | null> {
    const payload = this.buildPayload(reason, isFinished);
    if (!payload) return null;

    let response: PodcastListeningSnapshotIngestV2Response;
    try {
      response = await this.api.ingestListeningSessionV2(payload);
    } catch (error) {
      if (isMissingPodcastSessionError(error)) {
        this.clearSessionState();
        return null;
      }
      throw error;
    }
    this.onCommitted?.(response);
    return response;
  }

  async recordInteraction(): Promise<PodcastListeningSnapshotIngestV2Response | null> {
    this.markInteractionActive();
    return this.ingest("manual");
  }

  isInteractionActive(nowMs = Date.now()): boolean {
    return nowMs <= this.interactionActiveUntilMs;
  }

  private markInteractionActive(): void {
    this.interactionActiveUntilMs = Date.now() + this.interactionIdleMs;
  }

  async end(
    isFinished = false,
  ): Promise<PodcastListeningSnapshotIngestV2Response | null> {
    const payload = this.buildPayload("end", isFinished);
    if (!payload) return null;

    let response: PodcastListeningSnapshotIngestV2Response;
    try {
      response = await this.api.endListeningSessionV2(payload);
    } catch (error) {
      if (isMissingPodcastSessionError(error)) {
        this.clearSessionState();
        return null;
      }
      throw error;
    }
    this.onCommitted?.(response);
    this.clearSessionState();
    return response;
  }

  private clearSessionState(): void {
    this.sessionIdValue = null;
    this.sessionTokenValue = null;
  }

  protected buildPayload(
    reason: PodcastListeningSnapshotReason,
    isFinished: boolean,
  ): PodcastListeningSnapshotIngestV2Request | null {
    if (
      !this.isCurrent() ||
      !this.sessionIdValue ||
      (typeof this.sessionIdValue === "number" && !this.sessionTokenValue)
    ) {
      return null;
    }

    const snapshot = this.getSnapshot();
    const isInteracting = snapshot.isInteracting ?? this.isInteractionActive();
    this.seq += 1;

    return {
      session_id: this.sessionIdValue,
      session_token: this.sessionTokenValue,
      seq: this.seq,
      client_ts_ms: snapshot.clientTsMs ?? Date.now(),
      position_seconds: snapshot.positionSeconds,
      playback_rate: snapshot.playbackRate,
      is_playing: snapshot.isPlaying,
      is_interacting: isInteracting,
      reason,
      is_finished: isFinished,
    };
  }
}
