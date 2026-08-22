import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const expoPatchPath = resolve(
  process.cwd(),
  "../../patches/expo-audio@56.0.13.patch",
);
const rnaaPatchPath = resolve(
  process.cwd(),
  "../../patches/react-native-audio-api@0.13.3.patch",
);

describe("expo-audio realtime voice patch", () => {
  it("keeps Expo duplex routing and platform echo cancellation enabled", () => {
    const patch = readFileSync(expoPatchPath, "utf8");

    expect(patch).toContain(".playAndRecord");
    expect(patch).toContain(".voiceChat");
    expect(patch).toContain("MediaRecorder.AudioSource.VOICE_COMMUNICATION");
    expect(patch).toContain("MediaRecorder.AudioSource.MIC");
    expect(patch).toContain("shouldUseVoiceCommunicationAndroid");
    expect(patch).toContain("AudioManager.MODE_IN_COMMUNICATION");
    expect(patch).toContain("C.USAGE_VOICE_COMMUNICATION");
    expect(patch).toContain("AudioDeviceInfo.TYPE_BLUETOOTH_SCO");
    expect(patch).toContain("audioManager.setCommunicationDevice");
    expect(patch).toContain("diff --git a/expo-module.config.json");
  });

  it("keeps RNAA on the Android communication path", () => {
    const patch = readFileSync(rnaaPatchPath, "utf8");

    expect(patch).toContain("InputPreset::VoiceCommunication");
    expect(patch).toContain("Usage::VoiceCommunication");
    expect(patch).toContain("ContentType::Speech");
    expect(patch).toContain("AudioManager.MODE_IN_COMMUNICATION");
    expect(patch).toContain("AudioDeviceInfo.TYPE_BLUETOOTH_SCO");
    expect(patch).toContain("audioManager.setCommunicationDevice");
    expect(patch).toContain("oboe::Result::ErrorDisconnected");
    expect(patch).toContain("Stream disconnected while starting");
  });
});
