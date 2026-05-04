import { NativeModule, requireNativeModule } from 'expo-modules-core';

import type {
  LumoraMedia3PcmSpikeModuleEvents,
  LumoraMedia3PcmSpikeStats,
} from './LumoraMedia3PcmSpike.types';

declare class LumoraMedia3PcmSpikeModule extends NativeModule<LumoraMedia3PcmSpikeModuleEvents> {
  getStats(): LumoraMedia3PcmSpikeStats;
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

export default requireNativeModule<LumoraMedia3PcmSpikeModule>('LumoraMedia3PcmSpike');
