import {
  ProviderNeutralRealtimeCaptionClient,
  REALTIME_CAPTION_CAPABILITY_PATH,
  type RealtimeCaptionCapability,
  type RealtimeCaptionClientCallbacks,
  type RealtimeCaptionMode,
  type RealtimeCaptionSocket,
} from "@lumoralingo/shared";

import { apiGet, resolveAuthenticatedWebSocketUrl } from "./auth";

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

export async function getRealtimeCaptionCapability(
  mode?: RealtimeCaptionMode,
): Promise<RealtimeCaptionCapability> {
  const path = mode
    ? `${REALTIME_CAPTION_CAPABILITY_PATH}?mode=${mode}`
    : REALTIME_CAPTION_CAPABILITY_PATH;
  return apiGet<RealtimeCaptionCapability>(path);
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
