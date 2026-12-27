import {
  ProviderNeutralRealtimeCaptionClient,
  type RealtimeCaptionClientCallbacks,
  type RealtimeCaptionSocket,
} from "@noquitlingo/shared";

import { resolveAuthenticatedWebSocketUrl } from "./auth";

export type {
  CaptionCompletedEvent,
  CaptionErrorEvent,
  CaptionFinalEvent,
  CaptionPartialEvent,
  CaptionSessionReadyEvent,
  RealtimeCaptionClientCallbacks,
  RealtimeCaptionConnectionState,
  RealtimeCaptionMode,
} from "@noquitlingo/shared";
export { RealtimeCaptionClientError } from "@noquitlingo/shared";

interface RealtimeCaptionClientDependencies {
  canUse?: () => boolean;
  connectTimeoutMs?: number;
  createWebSocket?: (url: string) => WebSocket;
  resolveUrl?: (path: string) => Promise<string>;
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
      resolveUrl: dependencies.resolveUrl ?? resolveAuthenticatedWebSocketUrl,
    });
  }
}
