export type NoQuitLingoMedia3AudioChunkEvent = {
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

export type NoQuitLingoMedia3AudioProbeEvent = {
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

export type NoQuitLingoMedia3AudioStats = {
  copiedByteCount: number;
  droppedPacketCount: number;
  emittedChunkCount: number;
  emittedFrameCount: number;
  queuedPacketCount: number;
  sourceGeneration: number;
  tapGeneration: number;
  unsupportedPacketCount: number;
};

export type NoQuitLingoMedia3AudioMediaKind =
  "podcast_episode" | "audiobook_chapter";

export type NoQuitLingoMedia3AudioQueueItem = {
  artist?: string;
  artworkUrl?: string;
  bookId?: string;
  durationSeconds?: number;
  endTimeSeconds?: number;
  /** @deprecated Podcast compatibility alias. Prefer mediaId. */
  episodeId?: string;
  mediaId?: string;
  mediaKind?: NoQuitLingoMedia3AudioMediaKind;
  mediaRevision?: string;
  origin?: "local" | "remote";
  startPositionSeconds?: number;
  startTimeSeconds?: number;
  title?: string;
  trackId?: string;
  trackIndex?: number;
  uri: string;
};

export type NoQuitLingoMedia3AudioAppendQueueResult = {
  appended: boolean;
  mediaItemCount?: number;
  reason?: "service_missing" | "player_missing" | "empty" | "error";
};

export type NoQuitLingoMedia3PlaybackLedgerEvent = {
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

export type NoQuitLingoMedia3AudiobookProgressSnapshot = {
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

export type NoQuitLingoMedia3AudiobookProgressAck = {
  bookId: string;
  snapshotSeq: number;
  syncScopeId: string;
};

export type NoQuitLingoMedia3AudiobookProgressAckResult =
  NoQuitLingoMedia3AudiobookProgressAck & {
    status: "acked" | "already_absent" | "kept_newer" | "failed";
    currentSnapshotSeq?: number;
    error?: string;
  };

export type NoQuitLingoMedia3ActualPlayingSnapshot = {
  epoch: string;
  sampledAtMs: number;
  actualPlayingMs: number;
};

export type NoQuitLingoMedia3StartReceipt = {
  epoch: string;
  sourceGeneration: number;
};

export type NoQuitLingoMedia3AudioPlaybackStatusEvent = {
  actualPlayingSnapshot?: NoQuitLingoMedia3ActualPlayingSnapshot | null;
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
  mediaKind?: NoQuitLingoMedia3AudioMediaKind;
  playbackState: number;
  playing: boolean;
  positionMillis: number;
  reason: string;
  sourceGeneration: number;
  syncScopeId?: string;
};

export type NoQuitLingoMedia3PodcastProgressAck = {
  syncScopeId: string;
  episodeId: number;
  fact: "progress" | "completion";
  snapshotSeq: number;
};

export type NoQuitLingoMedia3PodcastProgressAckResult =
  NoQuitLingoMedia3PodcastProgressAck & {
    status: "acked" | "already_absent" | "kept_newer" | "failed";
    currentSnapshotSeq?: number;
    error?: string;
  };

export type NoQuitLingoMedia3PodcastProgressFact = {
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

export type NoQuitLingoMedia3PodcastCompletionFact = {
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

export type NoQuitLingoMedia3PodcastProgressSnapshot = {
  syncScopeId: string;
  episodeId: number;
  progress?: NoQuitLingoMedia3PodcastProgressFact;
  completion?: NoQuitLingoMedia3PodcastCompletionFact;
};

export type NoQuitLingoMedia3AudioPlaybackCacheInfo = {
  available: boolean;
  cacheInitialized?: boolean;
  cleared?: boolean;
  directoryName?: string;
  error?: string;
  maxSizeBytes: number;
  sizeBytes: number;
};

export type NoQuitLingoMedia3CurrentMetadata = {
  artist?: string;
  artworkUrl?: string;
  durationSeconds?: number;
  episodeId: string;
  playbackGeneration?: number;
  title?: string;
};

export type NoQuitLingoMedia3CurrentMetadataUpdateResult = {
  updated: boolean;
  reason?: "updated" | "not_current" | "player_missing";
};

export type NoQuitLingoMedia3AudioStartOptions = {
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
  mediaKind?: NoQuitLingoMedia3AudioMediaKind;
  mediaRevision?: string;
  origin?: "local" | "remote";
  initialFallbackUri?: string;
  isPlaying?: boolean;
  playbackRate?: number;
  playbackGeneration?: number;
  queue?: NoQuitLingoMedia3AudioQueueItem[];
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

export type NoQuitLingoPodcastClipExportOptions = {
  clipId: number;
  endSeconds: number;
  sourceUri: string;
  startSeconds: number;
};

export type NoQuitLingoPodcastClipExportResult = {
  byteSize: number;
  fileName: string;
  mimeType: "audio/mp4";
  reused: boolean;
  sourceSha256: string;
  uri: string;
};

export type NoQuitLingoMedia3PodcastActivity = {
  eventId: string;
  scope: string;
  episodeId: number;
  endedAtMs: number;
  seconds: number;
  timezone: string;
};

export type NoQuitLingoMedia3RecentReplayWindow = {
  startSeconds: number;
  endSeconds: number;
  sourceGeneration: number;
  tapGeneration: number;
};

export type NoQuitLingoMedia3RecentReplayAudio = {
  pcm16Base64: string;
  sampleRate: number;
  channelCount: number;
};

export type NoQuitLingoMedia3AudioNativeModuleContract = {
  getPendingPodcastActivity: (
    scope: string,
  ) => Promise<NoQuitLingoMedia3PodcastActivity[]>;
  ackPodcastActivity: (scope: string, ids: string[]) => Promise<void>;
  ackMedia3AudiobookProgressSnapshots: (options: {
    acks: NoQuitLingoMedia3AudiobookProgressAck[];
  }) => Promise<NoQuitLingoMedia3AudiobookProgressAckResult[]>;
  ackMedia3PodcastProgressSnapshots: (options: {
    acks: NoQuitLingoMedia3PodcastProgressAck[];
  }) => Promise<NoQuitLingoMedia3PodcastProgressAckResult[]>;
  ackPlaybackLedgerEvents: (maxSeq: number) => Promise<void>;
  appendQueue: (options: {
    queue: NoQuitLingoMedia3AudioQueueItem[];
    cacheOwnerScope?: string | null;
    cacheOwnerGeneration?: number;
  }) => Promise<NoQuitLingoMedia3AudioAppendQueueResult>;
  bindCacheOwner: (options: { scope: string | null }) => number;
  clearPlaybackCache: () => Promise<NoQuitLingoMedia3AudioPlaybackCacheInfo>;
  getPendingMedia3AudiobookProgressSnapshots: () => Promise<
    NoQuitLingoMedia3AudiobookProgressSnapshot[]
  >;
  getPendingMedia3PodcastProgressSnapshots: () => Promise<
    NoQuitLingoMedia3PodcastProgressSnapshot[]
  >;
  getPlaybackCacheInfo: () => Promise<NoQuitLingoMedia3AudioPlaybackCacheInfo>;
  getPlaybackLedgerEventsSince: (
    lastSeq: number,
  ) => Promise<NoQuitLingoMedia3PlaybackLedgerEvent[]>;
  getStats: () => NoQuitLingoMedia3AudioStats;
  snapshotRecentReplayAudio: (
    options: NoQuitLingoMedia3RecentReplayWindow & {
      cacheOwnerScope: string | null;
      cacheOwnerGeneration: number;
    },
  ) => Promise<NoQuitLingoMedia3RecentReplayAudio | null>;
  getActualPlayingSnapshot: () => NoQuitLingoMedia3ActualPlayingSnapshot | null;
  exportPodcastClip: (
    options: NoQuitLingoPodcastClipExportOptions,
  ) => Promise<NoQuitLingoPodcastClipExportResult>;
  isAvailable: () => boolean;
  pause: () => void;
  resume: () => void;
  seekTo: (seconds: number) => void;
  setPcmEnabled: (enabled: boolean) => void;
  setPlaybackRate: (rate: number) => void;
  updateCurrentMetadata: (
    metadata: NoQuitLingoMedia3CurrentMetadata,
  ) => Promise<NoQuitLingoMedia3CurrentMetadataUpdateResult>;
  /** Older installed binaries return void and cannot provide timing receipts. */
  start: (
    options: NoQuitLingoMedia3AudioStartOptions,
  ) => Promise<NoQuitLingoMedia3StartReceipt | void>;
  stop: () => Promise<void>;
};

export type NoQuitLingoMedia3AudioModuleEvents = {
  onPcmChunk: (params: NoQuitLingoMedia3AudioChunkEvent) => void;
  onPlaybackStatus: (params: NoQuitLingoMedia3AudioPlaybackStatusEvent) => void;
  onProbeEvent: (params: NoQuitLingoMedia3AudioProbeEvent) => void;
};
