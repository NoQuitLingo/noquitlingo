import {
  podcastApi,
  type ListeningMode,
  type ListeningSnapshotIngestV2Response,
  type ListeningSnapshotReason,
  type ListeningSessionStartV2Response,
} from "@lumoralingo/api";

export interface PodcastSessionSnapshot {
  positionSeconds: number;
  playbackRate: number;
  isPlaying: boolean;
  isInteracting?: boolean;
  clientTsMs?: number;
}

interface PodcastSessionTrackerOptions {
  episodeId: number;
  listeningMode: ListeningMode;
  getSnapshot: () => PodcastSessionSnapshot;
  onCommitted?: (response: ListeningSnapshotIngestV2Response) => void;
}

export class PodcastSessionTracker {
  private readonly episodeId: number;
  private readonly listeningMode: ListeningMode;
  private readonly getSnapshot: () => PodcastSessionSnapshot;
  private readonly onCommitted?: (
    response: ListeningSnapshotIngestV2Response,
  ) => void;

  private sessionIdValue: number | null = null;
  private sessionTokenValue: string | null = null;
  private seq = 0;

  constructor(options: PodcastSessionTrackerOptions) {
    this.episodeId = options.episodeId;
    this.listeningMode = options.listeningMode;
    this.getSnapshot = options.getSnapshot;
    this.onCommitted = options.onCommitted;
  }

  get sessionId() {
    return this.sessionIdValue;
  }

  get sessionToken() {
    return this.sessionTokenValue;
  }

  get currentSeq() {
    return this.seq;
  }

  async start(): Promise<ListeningSessionStartV2Response> {
    const response = await podcastApi.session.startV2(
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

    const response = await podcastApi.session.ingestV2(payload);
    this.onCommitted?.(response);
    return response;
  }

  async end(
    isFinished = false,
  ): Promise<ListeningSnapshotIngestV2Response | null> {
    const payload = this.buildPayload("end", isFinished);
    if (!payload) return null;

    const response = await podcastApi.session.endV2(payload);
    this.onCommitted?.(response);
    this.sessionIdValue = null;
    this.sessionTokenValue = null;
    return response;
  }

  private buildPayload(
    reason: ListeningSnapshotReason,
    isFinished: boolean,
  ) {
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
      is_interacting: snapshot.isInteracting ?? false,
      reason,
      is_finished: isFinished,
    };
  }
}
