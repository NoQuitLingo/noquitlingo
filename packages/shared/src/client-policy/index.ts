import type { ClientCapabilities } from "@noquitlingo/api";
import {
  ensureClientCapabilities,
  useClientPolicyFlag,
  useContinuingClientOffer,
} from "./runtime";

export {
  adoptProfileCapabilities,
  bindClientPolicyAdmission,
  ensureClientCapabilities,
  getClientCapabilitiesSnapshot,
  refreshClientCapabilities,
  refreshCapabilitiesOnRejection,
  setVerificationOnlyClientScope,
  useClientCapabilities,
  useContinuingClientOffer,
  watchClientOffer,
  useClientPolicyReady,
  useInitialClientPolicyOutage,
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

export function useBetaOptInAvailable(
  workflowKey: string | null = null,
): boolean {
  return useContinuingClientOffer(
    useClientPolicyFlag(betaOptInAvailable),
    workflowKey,
  );
}
