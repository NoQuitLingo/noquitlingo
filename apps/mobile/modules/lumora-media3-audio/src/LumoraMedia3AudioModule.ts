import { NativeModule, requireNativeModule } from 'expo-modules-core';

import type {
  LumoraMedia3AudioModuleEvents,
  LumoraMedia3AudioPlaybackCacheInfo,
  LumoraMedia3AudioStats,
} from './LumoraMedia3Audio.types';

declare class LumoraMedia3AudioModule extends NativeModule<LumoraMedia3AudioModuleEvents> {
  clearPlaybackCache(): Promise<LumoraMedia3AudioPlaybackCacheInfo>;
  getPlaybackCacheInfo(): Promise<LumoraMedia3AudioPlaybackCacheInfo>;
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
    isPlaying?: boolean;
    playbackRate?: number;
    startPositionSeconds?: number;
    title?: string;
    uri: string;
  }): Promise<void>;
  stop(): Promise<void>;
}

export default requireNativeModule<LumoraMedia3AudioModule>('LumoraMedia3Audio');
