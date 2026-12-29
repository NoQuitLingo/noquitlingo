import type { LiveAssistantProviderId } from "@noquitlingo/api";
import type { components } from "@noquitlingo/api/src/assistant-v2";

type SessionProfile = components["schemas"]["SessionProfile"];
export const compactAudioSuffix = ".ima";
export interface CompactAudioCodec {
  encode(data: ArrayBuffer, packQuiet?: boolean): ArrayBuffer;
  decode(data: ArrayBuffer): ArrayBuffer;
}

// Only adapter facts not supplied by session.ready. In particular, continuous
// playback does not promise incoming packets while the assistant is silent.
type ProviderMedia = {
  speechSource: "provider" | "local";
  mobilePacketMs?: number;
  immediateSpeechFrame?: boolean;
  requiresPlaybackReports?: boolean;
  reportMobileRoute?: boolean;
  packQuietMic?: boolean;
  audioDuringSilence?: boolean;
};
export const providerMedia: Record<LiveAssistantProviderId, ProviderMedia> = {
  gemini: {
    speechSource: "provider",
    mobilePacketMs: 40,
    immediateSpeechFrame: true,
  },
  openai: {
    speechSource: "provider",
    requiresPlaybackReports: true,
    reportMobileRoute: true,
  },
  openai_live: {
    speechSource: "local",
    packQuietMic: true,
    audioDuringSilence: true,
  },
};

/** Resolve once per ready socket, including reattachment. The server selects
 * playback and sampling; a codec offer alone never changes the wire format. */
export function resolveSessionMedia(
  provider: LiveAssistantProviderId,
  profile: SessionProfile,
  options: {
    mobile: boolean;
    preferImmediateSpeechFrame?: boolean;
    protocol?: string;
    compactAudio?: CompactAudioCodec;
  },
) {
  const traits = providerMedia[provider];
  const continuous = profile.playback_mode === "continuous";
  const tracked = profile.playback_mode === "tracked_items";
  const codec =
    continuous && options.protocol?.endsWith(compactAudioSuffix)
      ? options.compactAudio
      : undefined;
  const continuousCamera = profile.camera_mode === "continuous";
  return {
    continuous,
    tracked,
    stream: profile.playback_mode === "stream",
    codec,
    packQuietMic: !!codec && !!traits.packQuietMic,
    cameraAudioClock: !!codec && !!traits.audioDuringSilence,
    micPacketMs: options.mobile ? traits.mobilePacketMs : undefined,
    reportRoute: options.mobile && tracked && !!traits.reportMobileRoute,
    continuousCamera,
    // Local speech is detected on the mic callback. Never start image work there.
    immediateSpeechFrame:
      !continuousCamera &&
      traits.speechSource === "provider" &&
      !!traits.immediateSpeechFrame &&
      !!options.preferImmediateSpeechFrame,
  };
}
