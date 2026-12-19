import type { ClientCapabilities } from "@lumoralingo/api";
import { ensureClientCapabilities, useClientPolicyFlag } from "./runtime";

export {
  bindClientPolicyAdmission,
  ensureClientCapabilities,
  refreshClientCapabilities,
  refreshCapabilitiesOnRejection,
  setVerificationOnlyClientScope,
  useClientCapabilities,
  useClientPolicyReady,
} from "./runtime";

const relayAllowed = (capabilities: ClientCapabilities | null) =>
  capabilities?.features.podcast_audio_relay?.state === "available";
const betaOptInAvailable = (capabilities: ClientCapabilities | null) =>
  capabilities?.features.beta_opt_in?.state === "available";

export function usePodcastAudioRelayAllowed(): boolean {
  return useClientPolicyFlag(relayAllowed);
}

export async function ensurePodcastAudioRelayAllowed(): Promise<boolean> {
  return relayAllowed(await ensureClientCapabilities());
}

export function useBetaOptInAvailable(): boolean {
  return useClientPolicyFlag(betaOptInAvailable);
}
