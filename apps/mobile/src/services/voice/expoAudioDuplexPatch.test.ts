import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const expoPatchPath = resolve(
  process.cwd(),
  "../../patches/expo-audio@57.0.5.patch",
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

  it("rejects unavailable iOS input formats before any recording tap can abort the process", () => {
    const patch = readFileSync(expoPatchPath, "utf8");
    const guard = patch.indexOf("guard hardwareFormat.sampleRate.isFinite");
    expect(guard).toBeGreaterThan(0);
    expect(patch.slice(guard)).toContain("hardwareFormat.sampleRate > 0");
    expect(patch.slice(guard)).toContain("hardwareFormat.channelCount > 0");
    expect(patch.slice(guard)).toContain(
      'throw AudioStreamException("Microphone input is unavailable on this device.")',
    );
    // The native guard belongs immediately after hardware negotiation, before
    // both the converter fallback and normal installTap paths in Expo Audio.
    expect(patch.slice(guard)).toContain("let targetSampleRate");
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
