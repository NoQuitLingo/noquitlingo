import { authFetch } from "@lumoralingo/api";
import {
  useWordExplainer as useSharedWordExplainer,
  type ContextualLookupTelemetryEvent,
  type ExplainWordPayload,
  type UseWordExplainerOptions,
  type WordExplanationCleanup,
  type WordExplanationPrefetcher,
  type WordExplanationStreamer,
} from "@lumoralingo/shared";
import { useSettingsStore } from "@lumoralingo/store";
import EventSource, { type EventSourceOptions } from "react-native-sse";

import { buildContextualLookupAnalyticsPayload } from "../contextualLookup/contextualLookupAnalytics";
import { mobileContextualLookupStreamClient } from "../contextualLookup/mobileContextualLookupStreamClient";
import { createBufferedMobileChunkDispatcher } from "../contextualLookup/mobileSseChunkBuffer";
import {
  buildAuthenticatedSseOptions,
  buildCachedAuthenticatedSseOptions,
} from "../lib/authenticatedSse";
import { getApiBaseUrl } from "../lib/platform-init";
import { trackEvent } from "../utils/analyticsTracker";

export type {
  ExtraContext,
  InspectorData,
  LookupLoggedPayload,
  LookupSourceMeta,
  UseWordExplainerOptions,
} from "@lumoralingo/shared";
export { createBufferedMobileChunkDispatcher } from "../contextualLookup/mobileSseChunkBuffer";

const explainWordPath = "/api/sentence-study/explain-word";
const MOBILE_EXPLANATION_START_TIMEOUT_MS = 15_000;

export const buildExplanationSseOptions = (
  payload: ExplainWordPayload,
): EventSourceOptions => ({
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  },
  body: JSON.stringify(payload),
  pollingInterval: 0,
  timeoutBeforeConnection: 0,
  debug: false,
});

/**
 * Native initial-explanation transport. It returns cleanup synchronously so a
 * modal close can cancel even while account-scoped auth is still resolving.
 */
const streamMobileExplanation: WordExplanationStreamer = (
  payload,
  handlers,
) => {
  let closed = false;
  let finishing = false;
  let transportClosed = false;
  let source: EventSource | null = null;
  let startWatchdog: ReturnType<typeof setTimeout> | null = null;
  const chunkDispatcher = createBufferedMobileChunkDispatcher({
    isCurrent: handlers.isCurrent,
    onChunk: handlers.onChunk,
  });

  const clearStartWatchdog = () => {
    if (startWatchdog === null) return;
    clearTimeout(startWatchdog);
    startWatchdog = null;
  };

  const closeTransport = () => {
    clearStartWatchdog();
    if (transportClosed) return;
    transportClosed = true;
    source?.removeAllEventListeners();
    source?.close();
    source = null;
  };

  const cleanup: WordExplanationCleanup = () => {
    if (closed) return;
    closed = true;
    chunkDispatcher.cancel();
    closeTransport();
  };

  const fail = (message: string) => {
    if (closed || finishing) return;
    chunkDispatcher.flushNow();
    closed = true;
    closeTransport();
    if (handlers.isCurrent()) handlers.onError(new Error(message));
  };

  const finish = () => {
    if (closed || finishing) return;
    finishing = true;
    closeTransport();
    chunkDispatcher.finish(() => {
      if (closed) return;
      closed = true;
      if (handlers.isCurrent()) handlers.onDone();
    });
  };

  const connect = (options: EventSourceOptions) => {
    if (closed || !handlers.isCurrent()) return;
    try {
      source = new EventSource(`${getApiBaseUrl()}${explainWordPath}`, options);
    } catch {
      fail("Unable to start the initial AI explanation.");
      return;
    }

    source.addEventListener("open", clearStartWatchdog);
    source.addEventListener("message", (event) => {
      clearStartWatchdog();
      if (closed || finishing || !handlers.isCurrent() || !event.data) return;
      try {
        const parsed = JSON.parse(event.data) as Record<string, unknown>;
        if (parsed.type === "chunk" && typeof parsed.content === "string") {
          chunkDispatcher.push(parsed.content);
        } else if (parsed.type === "image_check") {
          if (
            parsed.suitable === true &&
            typeof parsed.image_prompt === "string"
          ) {
            handlers.onImagePrompt(parsed.image_prompt);
          }
        } else if (parsed.type === "error") {
          fail(
            typeof parsed.message === "string"
              ? parsed.message
              : "Initial AI explanation failed.",
          );
        } else if (parsed.type === "done") {
          finish();
        } else {
          fail("Initial AI explanation returned an invalid stream.");
        }
      } catch {
        fail("Initial AI explanation returned an invalid stream.");
      }
    });

    source.addEventListener("error", () => {
      fail("Unable to reach the initial AI explanation service.");
    });
    source.addEventListener("close", () => {
      if (!finishing) {
        fail("Initial AI explanation stream ended before completion.");
      }
    });
  };

  startWatchdog = setTimeout(() => {
    fail("Initial AI explanation connection timed out. Please try again.");
  }, MOBILE_EXPLANATION_START_TIMEOUT_MS);

  const baseOptions = buildExplanationSseOptions(payload);
  const cachedOptions = buildCachedAuthenticatedSseOptions(baseOptions);
  if (cachedOptions) {
    connect(cachedOptions);
  } else {
    void buildAuthenticatedSseOptions(baseOptions)
      .then(connect)
      .catch(() => {
        fail("Unable to authenticate the initial AI explanation request.");
      });
  }

  return cleanup;
};

const prefetchMobileExplanation: WordExplanationPrefetcher = async (
  payload,
) => {
  const response = await authFetch(explainWordPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (response.ok) await response.text();
};

export function useWordExplainer(options: UseWordExplainerOptions = {}) {
  const enabledDictionarySourceIds = useSettingsStore(
    (state) => state.enabledDictionarySourceIds,
  );
  const contextualLookupMaxTurns = useSettingsStore(
    (state) => state.contextualLookupMaxTurns,
  );
  const onContextualLookupTelemetry = (
    event: ContextualLookupTelemetryEvent,
  ) => {
    trackEvent(buildContextualLookupAnalyticsPayload(event));
    options.onContextualLookupTelemetry?.(event);
  };

  return useSharedWordExplainer({
    ...options,
    streamExplanation: options.streamExplanation ?? streamMobileExplanation,
    prefetchExplanation:
      options.prefetchExplanation ?? prefetchMobileExplanation,
    contextualLookupStreamClient:
      options.contextualLookupStreamClient ??
      mobileContextualLookupStreamClient,
    onContextualLookupTelemetry,
    deferDictionaryLookup: options.deferDictionaryLookup ?? true,
    dictionarySourceIds:
      options.dictionarySourceIds ?? enabledDictionarySourceIds,
    contextualLookupMaxTurns:
      options.contextualLookupMaxTurns ?? contextualLookupMaxTurns,
  });
}

export default useWordExplainer;
