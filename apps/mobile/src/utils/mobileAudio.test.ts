import { describe, expect, it, vi } from "vitest";

vi.mock("react-native", () => ({
  Platform: {
    OS: "ios",
  },
}));

vi.mock("expo-audio", () => ({
  AudioModule: {
    AudioRecorder: vi.fn(),
  },
  AudioQuality: {
    MEDIUM: 64,
  },
  IOSOutputFormat: {
    LINEARPCM: "lpcm",
  },
}));

import { Platform } from "react-native";
import {
  MOBILE_VOICE_RECORDING_OPTIONS,
  createPlatformRecordingOptions,
} from "./mobileAudio";

describe("mobile expo-audio utilities", () => {
  it("flattens shared recorder options to the active platform options", () => {
    vi.mocked(Platform).OS = "android";
    expect(createPlatformRecordingOptions(MOBILE_VOICE_RECORDING_OPTIONS)).toMatchObject({
      extension: ".m4a",
      sampleRate: 16000,
      numberOfChannels: 1,
      bitRate: 32000,
      outputFormat: "mpeg4",
      audioEncoder: "aac",
      isMeteringEnabled: false,
    });

    vi.mocked(Platform).OS = "ios";
    expect(createPlatformRecordingOptions(MOBILE_VOICE_RECORDING_OPTIONS)).toMatchObject({
      extension: ".wav",
      sampleRate: 16000,
      numberOfChannels: 1,
      bitRate: 32000,
      outputFormat: "lpcm",
      audioQuality: 64,
      linearPCMBitDepth: 16,
      linearPCMIsBigEndian: false,
      linearPCMIsFloat: false,
      isMeteringEnabled: false,
    });
  });
});
