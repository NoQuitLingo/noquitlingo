import {
  AudioModule,
  AudioQuality,
  IOSOutputFormat,
  type AudioRecorder,
  type RecordingOptions,
} from "expo-audio";
import { Platform } from "react-native";

export const MOBILE_VOICE_RECORDING_OPTIONS: RecordingOptions = {
  extension: ".m4a",
  sampleRate: 16000,
  numberOfChannels: 1,
  bitRate: 32000,
  android: {
    extension: ".m4a",
    outputFormat: "mpeg4",
    audioEncoder: "aac",
    sampleRate: 16000,
  },
  ios: {
    extension: ".wav",
    outputFormat: IOSOutputFormat.LINEARPCM,
    audioQuality: AudioQuality.MEDIUM,
    sampleRate: 16000,
    linearPCMBitDepth: 16,
    linearPCMIsBigEndian: false,
    linearPCMIsFloat: false,
  },
  web: {},
};

export function createPlatformRecordingOptions(options: RecordingOptions) {
  const commonOptions = {
    extension: options.extension,
    sampleRate: options.sampleRate,
    numberOfChannels: options.numberOfChannels,
    bitRate: options.bitRate,
    isMeteringEnabled: options.isMeteringEnabled ?? false,
  };

  if (Platform.OS === "ios") {
    return {
      ...commonOptions,
      ...options.ios,
    };
  }

  if (Platform.OS === "android") {
    return {
      ...commonOptions,
      ...options.android,
    };
  }

  return {
    ...commonOptions,
    ...options.web,
  };
}

export function createMobileAudioRecorder(
  options: RecordingOptions = MOBILE_VOICE_RECORDING_OPTIONS,
): AudioRecorder {
  return new AudioModule.AudioRecorder(
    createPlatformRecordingOptions(options) as Partial<RecordingOptions>,
  );
}
