export type AudioLiveCaptionSource =
  | "none"
  | "decoded-playback-pcm"
  | "playback-sample-stream";

export type AudioBackendId =
  | "media3"
  | "expo-audio"
  | "web-audio"
  | "html-audio";

export type AudioBackendCapabilities = {
  backgroundPlayback: boolean;
  lockScreenControls: boolean;
  nativeQueue: boolean;
  nativeAutoNext: boolean;
  durableNativeProgress: boolean;
  liveCaptionSource: AudioLiveCaptionSource;
  microphoneRecording: boolean;
  audioGraph: boolean;
  analyserNode: boolean;
  localFilePlayback: boolean;
  remoteUrlPlayback: boolean;
  remoteCache: boolean;
  hlsPlayback: boolean;
  playbackRate: boolean;
  pitchCorrection: boolean;
};
