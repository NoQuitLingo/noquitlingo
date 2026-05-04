export type LumoraMedia3PcmSpikeChunkEvent = {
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

export type LumoraMedia3PcmSpikeProbeEvent = {
  message?: string;
  playbackState?: number;
  positionMs?: number;
  reason?: number | string;
  sourceGeneration?: number;
  tapGeneration?: number;
  timestampMs: number;
  type: string;
};

export type LumoraMedia3PcmSpikeStats = {
  copiedByteCount: number;
  droppedPacketCount: number;
  emittedChunkCount: number;
  emittedFrameCount: number;
  queuedPacketCount: number;
  sourceGeneration: number;
  tapGeneration: number;
  unsupportedPacketCount: number;
};

export type LumoraMedia3PcmSpikePlaybackStatusEvent = {
  currentTime: number;
  didJustFinish: boolean;
  duration: number;
  durationMillis: number;
  isBuffering: boolean;
  isLoaded: true;
  playbackState: number;
  playing: boolean;
  positionMillis: number;
  reason: string;
  sourceGeneration: number;
};

export type LumoraMedia3PcmSpikeModuleEvents = {
  onPcmChunk: (params: LumoraMedia3PcmSpikeChunkEvent) => void;
  onPlaybackStatus: (params: LumoraMedia3PcmSpikePlaybackStatusEvent) => void;
  onProbeEvent: (params: LumoraMedia3PcmSpikeProbeEvent) => void;
};
