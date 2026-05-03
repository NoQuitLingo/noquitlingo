export type LumoraLivePcmModuleEvents = {
  onAudioSample: (params: {
    frames: number[];
    sampleRate: number;
    timestamp: number;
  }) => void;
};
