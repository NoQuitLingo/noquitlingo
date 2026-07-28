import {
  parseContextualLookupSseEvent,
  type ContextualLookupStreamClient,
  type ContextualLookupStreamHandlers,
  type ContextualLookupTransportError,
  type ContextualLookupTurnRequest,
} from "@lumoralingo/shared";
import EventSource, {
  type ErrorEvent as NativeSseErrorEvent,
  type EventSourceOptions,
} from "react-native-sse";

import {
  buildAuthenticatedSseOptions,
  buildCachedAuthenticatedSseOptions,
} from "../lib/authenticatedSse";
import { getApiBaseUrl } from "../lib/platform-init";
import { createBufferedMobileChunkDispatcher } from "./mobileSseChunkBuffer";

const FOLLOW_UP_PATH = "/api/contextual-lookup/follow-up";

export function buildContextualLookupSseOptions(
  request: ContextualLookupTurnRequest,
): EventSourceOptions {
  return {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    },
    body: JSON.stringify(request),
    pollingInterval: 0,
    timeoutBeforeConnection: 0,
    debug: false,
  };
}

function statusError(status: number): ContextualLookupTransportError {
  if (status === 404) {
    return {
      code: "feature_unavailable",
      message: "AI follow-up is not supported by this server.",
      retryable: false,
    };
  }
  if (status === 401 || status === 403) {
    return {
      code: "invalid_request",
      message: "Sign in again to ask an AI follow-up question.",
      retryable: false,
    };
  }
  if (status === 400 || status === 422) {
    return {
      code: "invalid_request",
      message: "The AI follow-up request was rejected.",
      retryable: false,
    };
  }
  if (status >= 500) {
    return {
      code: "upstream_error",
      message: "AI follow-up is temporarily unavailable.",
      retryable: true,
    };
  }
  return {
    code: "network_error",
    message: "Unable to reach the AI follow-up service.",
    retryable: true,
  };
}

interface NativeEventSourceLike {
  addEventListener(type: string, listener: (event: any) => void): void;
  removeAllEventListeners(): void;
  close(): void;
}

export interface MobileContextualLookupStreamDependencies {
  createEventSource?: (
    url: string,
    options: EventSourceOptions,
  ) => NativeEventSourceLike;
  getBaseUrl?: () => string;
  getCachedOptions?: (options: EventSourceOptions) => EventSourceOptions | null;
  authenticateOptions?: (
    options: EventSourceOptions,
  ) => Promise<EventSourceOptions>;
}

export function createMobileContextualLookupStreamClient({
  createEventSource = (url, options) => new EventSource(url, options),
  getBaseUrl = getApiBaseUrl,
  getCachedOptions = buildCachedAuthenticatedSseOptions,
  authenticateOptions = buildAuthenticatedSseOptions,
}: MobileContextualLookupStreamDependencies = {}): ContextualLookupStreamClient {
  return {
    streamTurn(
      request: ContextualLookupTurnRequest,
      handlers: ContextualLookupStreamHandlers,
    ) {
      let closed = false;
      let finishing = false;
      let transportClosed = false;
      let source: NativeEventSourceLike | null = null;
      const chunkBuffer = createBufferedMobileChunkDispatcher({
        isCurrent: () => !closed,
        onChunk: (content) => handlers.onEvent({ type: "chunk", content }),
      });

      const closeTransport = () => {
        if (transportClosed) return;
        transportClosed = true;
        source?.removeAllEventListeners();
        source?.close();
        source = null;
      };

      const cleanup = () => {
        if (closed) return;
        closed = true;
        chunkBuffer.cancel();
        closeTransport();
      };

      const failTransport = (error: ContextualLookupTransportError) => {
        if (closed || finishing) return;
        chunkBuffer.flushNow();
        closed = true;
        closeTransport();
        handlers.onTransportError(error);
      };

      const connect = (options: EventSourceOptions) => {
        if (closed) return;
        try {
          source = createEventSource(
            `${getBaseUrl()}${FOLLOW_UP_PATH}`,
            options,
          );
        } catch {
          failTransport({
            code: "network_error",
            message: "Unable to start the AI follow-up request.",
            retryable: true,
          });
          return;
        }

        source.addEventListener(
          "message",
          (event: { data?: string | null }) => {
            if (closed || finishing || !event.data) return;
            try {
              const parsed = parseContextualLookupSseEvent(
                JSON.parse(event.data),
              );
              if (parsed.type === "chunk") {
                chunkBuffer.push(parsed.content);
                return;
              }
              if (parsed.type === "error") {
                // Preserve all partial text before transitioning the assistant
                // message to error; the server's unique done still terminates.
                chunkBuffer.flushNow();
                handlers.onEvent(parsed);
                return;
              }

              finishing = true;
              closeTransport();
              chunkBuffer.finish(() => {
                if (closed) return;
                closed = true;
                handlers.onEvent({ type: "done" });
              });
            } catch {
              failTransport({
                code: "protocol_error",
                message: "AI follow-up returned an invalid stream.",
                retryable: true,
              });
            }
          },
        );

        source.addEventListener("error", (event: NativeSseErrorEvent | any) => {
          if (closed || finishing) return;
          const status =
            typeof event?.xhrStatus === "number" ? event.xhrStatus : 0;
          failTransport(statusError(status));
        });

        source.addEventListener("close", () => {
          if (closed || finishing) return;
          failTransport({
            code: "protocol_error",
            message: "AI follow-up stream ended before completion.",
            retryable: true,
          });
        });
      };

      const baseOptions = buildContextualLookupSseOptions(request);
      const cached = getCachedOptions(baseOptions);
      if (cached) {
        connect(cached);
      } else {
        void authenticateOptions(baseOptions)
          .then(connect)
          .catch(() => {
            failTransport({
              code: "network_error",
              message: "Unable to authenticate the AI follow-up request.",
              retryable: true,
            });
          });
      }

      return cleanup;
    },
  };
}

export const mobileContextualLookupStreamClient =
  createMobileContextualLookupStreamClient();
