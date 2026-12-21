import {
  ProviderNeutralRealtimeCaptionClient,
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

export function createLookupDictationClient(
  callbacks: RealtimeCaptionClientCallbacks,
  canUse?: () => boolean,
) {
  return new RealtimeCaptionClient(callbacks, {
    canUse,
    resolveUrl: () =>
      resolveAuthenticatedVoiceWebSocketUrl("/api/voice/captions/dictation/ws"),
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
