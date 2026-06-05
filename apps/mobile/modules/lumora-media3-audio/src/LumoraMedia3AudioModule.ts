import { NativeModule, requireNativeModule } from 'expo-modules-core';

import type {
  LumoraMedia3AudioAppendQueueResult,
  LumoraMedia3AudioModuleEvents,
  LumoraMedia3AudioPlaybackCacheInfo,
  LumoraMedia3PodcastProgressAck,
  LumoraMedia3PodcastProgressAckResult,
  LumoraMedia3PodcastProgressSnapshot,
  LumoraMedia3AudioQueueItem,
  LumoraMedia3AudioStats,
} from './LumoraMedia3Audio.types';

declare class LumoraMedia3AudioModule extends NativeModule<LumoraMedia3AudioModuleEvents> {
  appendQueue(options: {
    queue: LumoraMedia3AudioQueueItem[];
  }): Promise<LumoraMedia3AudioAppendQueueResult>;
  clearPlaybackCache(): Promise<LumoraMedia3AudioPlaybackCacheInfo>;
  getPlaybackCacheInfo(): Promise<LumoraMedia3AudioPlaybackCacheInfo>;
  getPendingMedia3PodcastProgressSnapshots(): Promise<LumoraMedia3PodcastProgressSnapshot[]>;
  ackMedia3PodcastProgressSnapshots(options: {
    acks: LumoraMedia3PodcastProgressAck[];
  }): Promise<LumoraMedia3PodcastProgressAckResult[]>;
  getStats(): LumoraMedia3AudioStats;
  isAvailable(): boolean;
  pause(): void;
  resume(): void;
  seekTo(seconds: number): void;
  setPcmEnabled(enabled: boolean): void;
  setPlaybackRate(rate: number): void;
  start(options: {
    artist?: string;
    artworkUrl?: string;
    durationSeconds?: number;
    emitPcm?: boolean;
    episodeId?: string;
    isPlaying?: boolean;
    playbackRate?: number;
    queue?: LumoraMedia3AudioQueueItem[];
    replayRunId?: string;
    startPositionSeconds?: number;
    startedFromFinished?: boolean;
    syncScopeId?: string;
    title?: string;
    uri: string;
  }): Promise<void>;
  stop(): Promise<void>;
}

export default requireNativeModule<LumoraMedia3AudioModule>('LumoraMedia3Audio');
