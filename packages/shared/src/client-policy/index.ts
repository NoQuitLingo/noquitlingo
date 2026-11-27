import type { ClientPolicy } from "@lumoralingo/api";
import { ensureClientPolicy, useClientPolicyFlag } from "./runtime";

export { bindClientPolicyAdmission, useClientPolicyReady } from "./runtime";

const relayAllowed = (policy: ClientPolicy | null) =>
  policy?.podcast_audio?.relay_allowed === true;
const betaOptInAvailable = (policy: ClientPolicy | null) =>
  policy?.beta?.opt_in_available === true;

export function usePodcastAudioRelayAllowed(): boolean {
  return useClientPolicyFlag(relayAllowed);
}

export async function ensurePodcastAudioRelayAllowed(): Promise<boolean> {
  return relayAllowed(await ensureClientPolicy());
}

export function useBetaOptInAvailable(): boolean {
  return useClientPolicyFlag(betaOptInAvailable);
}
