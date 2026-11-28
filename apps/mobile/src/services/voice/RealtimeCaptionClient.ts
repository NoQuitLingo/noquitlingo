import { apiGet } from "@lumoralingo/api";
import {
  ProviderNeutralRealtimeCaptionClient,
  REALTIME_CAPTION_CAPABILITY_PATH,
  type RealtimeCaptionCapability,
  type RealtimeCaptionClientCallbacks,
  type RealtimeCaptionSocket,
} from "@lumoralingo/shared";

import { resolveAuthenticatedVoiceWebSocketUrl } from "./voiceWebSocket";

export type {
  CaptionCompletedEvent,
  CaptionErrorEvent,
  CaptionFinalEvent,
  CaptionPartialEvent,
  CaptionSessionReadyEvent,
  RealtimeCaptionCapability,
  RealtimeCaptionClientCallbacks,
  RealtimeCaptionConnectionState,
  RealtimeCaptionMode,
} from "@lumoralingo/shared";
export { RealtimeCaptionClientError } from "@lumoralingo/shared";

interface RealtimeCaptionClientDependencies {
  canUse?: () => boolean;
  connectTimeoutMs?: number;
  createWebSocket?: (url: string) => WebSocket;
  resolveUrl?: (path: string) => Promise<string>;
}

export async function getRealtimeCaptionCapability(): Promise<RealtimeCaptionCapability> {
  return apiGet(
    REALTIME_CAPTION_CAPABILITY_PATH,
  ) as Promise<RealtimeCaptionCapability>;
}

const lookupDictationPath = "/api/voice/captions/dictation";

export async function getLookupDictationCapability(): Promise<RealtimeCaptionCapability> {
  return apiGet(
    `${lookupDictationPath}/capability`,
  ) as Promise<RealtimeCaptionCapability>;
}

export function createLookupDictationClient(
  callbacks: RealtimeCaptionClientCallbacks,
  canUse?: () => boolean,
) {
  return new RealtimeCaptionClient(callbacks, {
    canUse,
    resolveUrl: () =>
      resolveAuthenticatedVoiceWebSocketUrl(`${lookupDictationPath}/ws`),
  });
}

export class RealtimeCaptionClient extends ProviderNeutralRealtimeCaptionClient {
  constructor(
    callbacks: RealtimeCaptionClientCallbacks = {},
    dependencies: RealtimeCaptionClientDependencies = {},
  ) {
    const createWebSocket =
      dependencies.createWebSocket ?? ((url: string) => new WebSocket(url));
    super(callbacks, {
      canUse: dependencies.canUse,
      connectTimeoutMs: dependencies.connectTimeoutMs,
      createWebSocket: (url) =>
        createWebSocket(url) as unknown as RealtimeCaptionSocket,
      resolveUrl:
        dependencies.resolveUrl ?? resolveAuthenticatedVoiceWebSocketUrl,
    });
  }
}
