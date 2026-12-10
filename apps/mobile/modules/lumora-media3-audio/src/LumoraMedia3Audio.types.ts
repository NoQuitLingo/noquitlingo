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

export type LumoraMedia3AudioMediaKind =
  "podcast_episode" | "audiobook_chapter";

export type LumoraMedia3AudioQueueItem = {
  artist?: string;
  artworkUrl?: string;
  bookId?: string;
  durationSeconds?: number;
  endTimeSeconds?: number;
  /** @deprecated Podcast compatibility alias. Prefer mediaId. */
  episodeId?: string;
  mediaId?: string;
  mediaKind?: LumoraMedia3AudioMediaKind;
  mediaRevision?: string;
  origin?: "local" | "remote";
  startPositionSeconds?: number;
  startTimeSeconds?: number;
  title?: string;
  trackId?: string;
  trackIndex?: number;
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

export type LumoraMedia3AudiobookProgressSnapshot = {
  bookId: string;
  durationSeconds?: number;
  eventId: string;
  isFinished: boolean;
  lastMode: "listen";
  mediaRevision?: string;
  nativeRunId: string;
  origin: "local" | "remote";
  positionSeconds: number;
  reason:
    | "playing_checkpoint"
    | "pause"
    | "seek"
    | "release"
    | "auto_transition"
    | "item_completed"
    | "playlist_ended";
  snapshotSeq: number;
  sourceGeneration: number;
  syncScopeId: string;
  trackId: string;
  trackIndex: number;
  updatedAtMs: number;
};

export type LumoraMedia3AudiobookProgressAck = {
  bookId: string;
  snapshotSeq: number;
  syncScopeId: string;
};

export type LumoraMedia3AudiobookProgressAckResult =
  LumoraMedia3AudiobookProgressAck & {
    status: "acked" | "already_absent" | "kept_newer" | "failed";
    currentSnapshotSeq?: number;
    error?: string;
  };

export type LumoraMedia3ActualPlayingSnapshot = {
  epoch: string;
  sampledAtMs: number;
  actualPlayingMs: number;
};

export type LumoraMedia3StartReceipt = {
  epoch: string;
  sourceGeneration: number;
};

export type LumoraMedia3AudioPlaybackStatusEvent = {
  actualPlayingSnapshot?: LumoraMedia3ActualPlayingSnapshot | null;
  /** Immediate audiobook successor held offline until explicit Play/Retry. */
  blockedNextChapterId?: string;
  currentTime: number;
  didJustFinish: boolean;
  duration: number;
  durationMillis: number;
  isBuffering: boolean;
  isLoaded: true;
  mediaId?: string;
  mediaItemIndex?: number;
  mediaKind?: LumoraMedia3AudioMediaKind;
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
  activityVersion?: 2 | 3;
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
  activityVersion?: 2 | 3;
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
  bookId?: string;
  durationSeconds?: number;
  emitPcm?: boolean;
  localActivityTracking?: boolean;
  endTimeSeconds?: number;
  /** @deprecated Podcast compatibility alias. Prefer mediaId. */
  episodeId?: string;
  mediaId?: string;
  mediaKind?: LumoraMedia3AudioMediaKind;
  mediaRevision?: string;
  origin?: "local" | "remote";
  initialFallbackUri?: string;
  isPlaying?: boolean;
  playbackRate?: number;
  playbackGeneration?: number;
  queue?: LumoraMedia3AudioQueueItem[];
  replayRunId?: string;
  startPositionSeconds?: number;
  startedFromFinished?: boolean;
  startTimeSeconds?: number;
  syncScopeId?: string;
  title?: string;
  trackId?: string;
  trackIndex?: number;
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

export type LumoraMedia3PodcastActivity = {
  eventId: string;
  scope: string;
  episodeId: number;
  endedAtMs: number;
  seconds: number;
  timezone: string;
};

export type LumoraMedia3RecentReplayWindow = {
  startSeconds: number;
  endSeconds: number;
  sourceGeneration: number;
  tapGeneration: number;
};

export type LumoraMedia3RecentReplayAudio = {
  pcm16Base64: string;
  sampleRate: number;
  channelCount: number;
};

export type LumoraMedia3AudioNativeModuleContract = {
  getPendingPodcastActivity: (
    scope: string,
  ) => Promise<LumoraMedia3PodcastActivity[]>;
  ackPodcastActivity: (scope: string, ids: string[]) => Promise<void>;
  ackMedia3AudiobookProgressSnapshots: (options: {
    acks: LumoraMedia3AudiobookProgressAck[];
  }) => Promise<LumoraMedia3AudiobookProgressAckResult[]>;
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
  getPendingMedia3AudiobookProgressSnapshots: () => Promise<
    LumoraMedia3AudiobookProgressSnapshot[]
  >;
  getPendingMedia3PodcastProgressSnapshots: () => Promise<
    LumoraMedia3PodcastProgressSnapshot[]
  >;
  getPlaybackCacheInfo: () => Promise<LumoraMedia3AudioPlaybackCacheInfo>;
  getPlaybackLedgerEventsSince: (
    lastSeq: number,
  ) => Promise<LumoraMedia3PlaybackLedgerEvent[]>;
  getStats: () => LumoraMedia3AudioStats;
  snapshotRecentReplayAudio: (
    options: LumoraMedia3RecentReplayWindow & {
      cacheOwnerScope: string | null;
      cacheOwnerGeneration: number;
    },
  ) => Promise<LumoraMedia3RecentReplayAudio | null>;
  getActualPlayingSnapshot: () => LumoraMedia3ActualPlayingSnapshot | null;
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
  /** Older installed binaries return void and cannot provide timing receipts. */
  start: (
    options: LumoraMedia3AudioStartOptions,
  ) => Promise<LumoraMedia3StartReceipt | void>;
  stop: () => Promise<void>;
};

export type LumoraMedia3AudioModuleEvents = {
  onPcmChunk: (params: LumoraMedia3AudioChunkEvent) => void;
  onPlaybackStatus: (params: LumoraMedia3AudioPlaybackStatusEvent) => void;
  onProbeEvent: (params: LumoraMedia3AudioProbeEvent) => void;
};
