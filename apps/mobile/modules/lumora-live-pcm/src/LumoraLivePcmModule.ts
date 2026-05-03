import { NativeModule, requireNativeModule } from 'expo-modules-core';

import { LumoraLivePcmModuleEvents } from './LumoraLivePcm.types';

declare class LumoraLivePcmModule extends NativeModule<LumoraLivePcmModuleEvents> {
  isAvailable(): boolean;
  pause(): void;
  resume(): void;
  seekTo(seconds: number): void;
  setPlaybackRate(rate: number): void;
  start(options: {
    isPlaying: boolean;
    playbackRate: number;
    startPositionSeconds: number;
    uri: string;
  }): Promise<void>;
  stop(): Promise<void>;
}

// This call loads the native module object from the JSI.
export default requireNativeModule<LumoraLivePcmModule>('LumoraLivePcm');
