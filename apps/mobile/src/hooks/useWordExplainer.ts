import { authFetch } from "@lumoralingo/api";
import {
  useWordExplainer as useSharedWordExplainer,
  type ExplainWordPayload,
  type UseWordExplainerOptions,
  type WordExplanationCleanup,
  type WordExplanationPrefetcher,
  type WordExplanationStreamer,
} from "@lumoralingo/shared";
import EventSource from "react-native-sse";
import {
  buildAuthenticatedSseOptions,
  buildCachedAuthenticatedSseOptions,
} from "../lib/authenticatedSse";
import { getApiBaseUrl } from "../lib/platform-init";

export type {
  ExtraContext,
  InspectorData,
  LookupLoggedPayload,
  LookupSourceMeta,
  UseWordExplainerOptions,
} from "@lumoralingo/shared";

const explainWordPath = "/api/sentence-study/explain-word";

const buildExplanationSseOptions = (payload: ExplainWordPayload) => ({
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    Accept: "text/event-stream",
  },
  body: JSON.stringify(payload),
  pollingInterval: 0,
  debug: false,
});

const streamMobileExplanation: WordExplanationStreamer = async (
  payload: ExplainWordPayload,
  handlers,
) => {
  const baseOptions = buildExplanationSseOptions(payload);
  let options = buildCachedAuthenticatedSseOptions(baseOptions);

  if (!options) {
    options = await buildAuthenticatedSseOptions(baseOptions);
  }

  if (!handlers.isCurrent()) {
    return;
  }

  const es = new EventSource(`${getApiBaseUrl()}${explainWordPath}`, options);
  let closed = false;

  const cleanup: WordExplanationCleanup = () => {
    if (closed) return;
    closed = true;
    es.removeAllEventListeners();
    es.close();
  };

  es.addEventListener("message", (event) => {
    if (!handlers.isCurrent()) return;

    const data = event.data;
    if (!data) return;

    try {
      const parsed = JSON.parse(data);

      if (parsed.type === "chunk") {
        handlers.onChunk(parsed.content);
      } else if (parsed.type === "image_check") {
        if (parsed.suitable && parsed.image_prompt) {
          handlers.onImagePrompt(parsed.image_prompt);
        }
      } else if (parsed.type === "done") {
        handlers.onDone();
        cleanup();
      }
    } catch (error) {
      handlers.onError(error);
    }
  });

  es.addEventListener("error", (event: any) => {
    if (!handlers.isCurrent()) return;

    if (event.type === "error") {
      console.error("[useWordExplainer] SSE Connection error:", event.message);
    } else if (event.type === "exception") {
      console.error("[useWordExplainer] SSE Exception:", event.message);
    }

    handlers.onError(event);
    cleanup();
  });

  es.addEventListener("close" as any, () => {
    if (closed) return;
    closed = true;
    if (handlers.isCurrent()) {
      handlers.onDone();
    }
  });

  return cleanup;
};

const prefetchMobileExplanation: WordExplanationPrefetcher = async (payload) => {
  const response = await authFetch(explainWordPath, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });

  if (response.ok) {
    await response.text();
  }
};

export function useWordExplainer(options: UseWordExplainerOptions = {}) {
  return useSharedWordExplainer({
    ...options,
    streamExplanation: options.streamExplanation ?? streamMobileExplanation,
    prefetchExplanation: options.prefetchExplanation ?? prefetchMobileExplanation,
    deferDictionaryLookup: options.deferDictionaryLookup ?? true,
  });
}

export default useWordExplainer;
