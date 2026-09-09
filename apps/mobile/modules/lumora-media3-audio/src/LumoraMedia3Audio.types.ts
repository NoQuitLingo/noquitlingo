export type LumoraMedia3AudioChunkEvent = {
  byteLength: number;
  channelCount: 1;
  droppedPacketCount: number;
  frameCount: number;
  mediaEndTime: number;
  mediaStartTime: number;
  pcm16Base64: string;
  sampleRate: 16000;
  sequence: number;
  sourceGeneration: number;
  tapGeneration: number;
};

export type LumoraMedia3AudioProbeEvent = {
  message?: string;
  playbackState?: number;
  positionMs?: number;
  reason?: number | string;
  sourceGeneration?: number;
  syncScopeId?: string;
  tapGeneration?: number;
  timestampMs: number;
  type: string;
};

export type LumoraMedia3AudioStats = {
  copiedByteCount: number;
  droppedPacketCount: number;
  emittedChunkCount: number;
  emittedFrameCount: number;
  queuedPacketCount: number;
  sourceGeneration: number;
  tapGeneration: number;
  unsupportedPacketCount: number;
};

export type LumoraMedia3AudioQueueItem = {
  artist?: string;
  artworkUrl?: string;
  durationSeconds?: number;
  episodeId: string;
  startPositionSeconds?: number;
  title?: string;
  uri: string;
};

export type LumoraMedia3AudioAppendQueueResult = {
  appended: boolean;
  mediaItemCount?: number;
  reason?: "service_missing" | "player_missing" | "empty" | "error";
};

export type LumoraMedia3PlaybackLedgerEvent = {
  atElapsedRealtimeMs?: number;
  atWallClockMs?: number;
  category?:
    | "network_timeout"
    | "network_unavailable"
    | "http_status"
    | "decoder"
    | "source"
    | "unknown";
  currentIndex?: number;
  currentMediaId?: string;
  durationMs?: number;
  errorClass?: string;
  errorCode?: string | number;
  errorCodeName?: string;
  errorMessage?: string;
  isPlaying?: boolean;
  mediaId?: string;
  mediaItemCount?: number;
  nativeRunId?: string;
  nativeSeq: number;
  playbackState?: number;
  playWhenReady?: boolean;
  positionMs?: number;
  previousMediaId?: string;
  reason?: number | string;
  recoverable?: boolean;
  sourceGeneration?: number;
  syncScopeId?: string;
  type: string;
};

export type LumoraMedia3AudioPlaybackStatusEvent = {
  currentTime: number;
  didJustFinish: boolean;
  duration: number;
  durationMillis: number;
  isBuffering: boolean;
  isLoaded: true;
  mediaId?: string;
  mediaItemIndex?: number;
  playbackState: number;
  playing: boolean;
  positionMillis: number;
  reason: string;
  sourceGeneration: number;
  syncScopeId?: string;
};

export type LumoraMedia3PodcastProgressAck = {
  syncScopeId: string;
  episodeId: number;
  fact: "progress" | "completion";
  snapshotSeq: number;
};

export type LumoraMedia3PodcastProgressAckResult =
  LumoraMedia3PodcastProgressAck & {
    status: "acked" | "already_absent" | "kept_newer" | "failed";
    currentSnapshotSeq?: number;
    error?: string;
  };

export type LumoraMedia3PodcastProgressFact = {
  fact: "progress";
  syncScopeId: string;
  episodeId: number;
  reason: "playing_checkpoint" | "pause" | "seek" | "release";
  isPlaying: boolean;
  replayRunId?: string;
  startedFromFinished?: boolean;
  positionSeconds: number;
  durationSeconds?: number;
  updatedAtMs: number;
  nativeRunId: string;
  snapshotSeq: number;
  playbackRate?: number;
  sourceGeneration: number;
};

export type LumoraMedia3PodcastCompletionFact = {
  fact: "completion";
  syncScopeId: string;
  episodeId: number;
  reason: "auto_transition" | "item_completed" | "playlist_ended";
  isPlaying: false;
  completedAtMs: number;
  updatedAtMs: number;
  completedPositionSeconds: number;
  completedDurationSeconds?: number;
  nativeRunId: string;
  snapshotSeq: number;
  playbackRate?: number;
  sourceGeneration: number;
};

export type LumoraMedia3PodcastProgressSnapshot = {
  syncScopeId: string;
  episodeId: number;
  progress?: LumoraMedia3PodcastProgressFact;
  completion?: LumoraMedia3PodcastCompletionFact;
};

export type LumoraMedia3AudioPlaybackCacheInfo = {
  available: boolean;
  cacheInitialized?: boolean;
  cleared?: boolean;
  directoryName?: string;
  error?: string;
  maxSizeBytes: number;
  sizeBytes: number;
};

export type LumoraMedia3CurrentMetadata = {
  artist?: string;
  artworkUrl?: string;
  durationSeconds?: number;
  episodeId: string;
  playbackGeneration?: number;
  title?: string;
};

export type LumoraMedia3CurrentMetadataUpdateResult = {
  updated: boolean;
  reason?: "updated" | "not_current" | "player_missing";
};

export type LumoraMedia3AudioStartOptions = {
  /** Full credential-free backend/basepath/account scope; never a token/URI. */
  cacheOwnerScope?: string | null;
  /** Native-issued, process-local fence. Not part of persistent cache identity. */
  cacheOwnerGeneration?: number;
  artist?: string;
  artworkUrl?: string;
  durationSeconds?: number;
  emitPcm?: boolean;
  episodeId?: string;
  initialFallbackUri?: string;
  isPlaying?: boolean;
  playbackRate?: number;
  playbackGeneration?: number;
  queue?: LumoraMedia3AudioQueueItem[];
  replayRunId?: string;
  startPositionSeconds?: number;
  startedFromFinished?: boolean;
  syncScopeId?: string;
  title?: string;
  uri: string;
};

export type LumoraPodcastClipExportOptions = {
  clipId: number;
  endSeconds: number;
  sourceUri: string;
  startSeconds: number;
};

export type LumoraPodcastClipExportResult = {
  byteSize: number;
  fileName: string;
  mimeType: "audio/mp4";
  reused: boolean;
  sourceSha256: string;
  uri: string;
};

export type LumoraMedia3AudioNativeModuleContract = {
  ackMedia3PodcastProgressSnapshots: (options: {
    acks: LumoraMedia3PodcastProgressAck[];
  }) => Promise<LumoraMedia3PodcastProgressAckResult[]>;
  ackPlaybackLedgerEvents: (maxSeq: number) => Promise<void>;
  appendQueue: (options: {
    queue: LumoraMedia3AudioQueueItem[];
    cacheOwnerScope?: string | null;
    cacheOwnerGeneration?: number;
  }) => Promise<LumoraMedia3AudioAppendQueueResult>;
  bindCacheOwner: (options: { scope: string | null }) => number;
  clearPlaybackCache: () => Promise<LumoraMedia3AudioPlaybackCacheInfo>;
  getPendingMedia3PodcastProgressSnapshots: () => Promise<
    LumoraMedia3PodcastProgressSnapshot[]
  >;
  getPlaybackCacheInfo: () => Promise<LumoraMedia3AudioPlaybackCacheInfo>;
  getPlaybackLedgerEventsSince: (
    lastSeq: number,
  ) => Promise<LumoraMedia3PlaybackLedgerEvent[]>;
  getStats: () => LumoraMedia3AudioStats;
  exportPodcastClip: (
    options: LumoraPodcastClipExportOptions,
  ) => Promise<LumoraPodcastClipExportResult>;
  isAvailable: () => boolean;
  pause: () => void;
  resume: () => void;
  seekTo: (seconds: number) => void;
  setPcmEnabled: (enabled: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  updateCurrentMetadata: (
    metadata: LumoraMedia3CurrentMetadata,
  ) => Promise<LumoraMedia3CurrentMetadataUpdateResult>;
  start: (options: LumoraMedia3AudioStartOptions) => Promise<void>;
  stop: () => Promise<void>;
};

export type LumoraMedia3AudioModuleEvents = {
  onPcmChunk: (params: LumoraMedia3AudioChunkEvent) => void;
  onPlaybackStatus: (params: LumoraMedia3AudioPlaybackStatusEvent) => void;
  onProbeEvent: (params: LumoraMedia3AudioProbeEvent) => void;
};
