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
  title?: string;
  uri: string;
};

export type LumoraMedia3AudioAppendQueueResult = {
  appended: boolean;
  mediaItemCount?: number;
  reason?: 'service_missing' | 'player_missing' | 'empty' | 'error';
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
  fact: 'progress' | 'completion';
  snapshotSeq: number;
};

export type LumoraMedia3PodcastProgressAckResult = LumoraMedia3PodcastProgressAck & {
  status: 'acked' | 'already_absent' | 'kept_newer' | 'failed';
  currentSnapshotSeq?: number;
  error?: string;
};

export type LumoraMedia3PodcastProgressSnapshot = {
  syncScopeId: string;
  episodeId: number;
  progress?: Record<string, unknown>;
  completion?: Record<string, unknown>;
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

export type LumoraMedia3AudioModuleEvents = {
  onPcmChunk: (params: LumoraMedia3AudioChunkEvent) => void;
  onPlaybackStatus: (params: LumoraMedia3AudioPlaybackStatusEvent) => void;
  onProbeEvent: (params: LumoraMedia3AudioProbeEvent) => void;
};
