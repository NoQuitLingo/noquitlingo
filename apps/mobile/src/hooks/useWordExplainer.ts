import { authFetch } from "@lumoralingo/api";
import {
  useWordExplainer as useSharedWordExplainer,
  type ExplainWordPayload,
  type UseWordExplainerOptions,
  type WordExplanationCleanup,
  type WordExplanationPrefetcher,
  type WordExplanationStreamHandlers,
  type WordExplanationStreamer,
} from "@lumoralingo/shared";
import EventSource from "react-native-sse";
import { useSettingsStore } from "@lumoralingo/store";
import {
  buildAuthenticatedSseOptions,
  buildCachedAuthenticatedSseOptions,
} from "../lib/authenticatedSse";
import { useDictionarySourcePreferenceIds } from "../lib/dictionarySourcePreferences";
import { getApiBaseUrl } from "../lib/platform-init";

export type {
  ExtraContext,
  InspectorData,
  LookupLoggedPayload,
  LookupSourceMeta,
  UseWordExplainerOptions,
} from "@lumoralingo/shared";

const explainWordPath = "/api/sentence-study/explain-word";
const MOBILE_EXPLANATION_CHUNK_FLUSH_MS = 30;
const MOBILE_EXPLANATION_MAX_CHARS_PER_FLUSH = 64;

type BufferedChunkHandlers = Pick<
  WordExplanationStreamHandlers,
  "isCurrent" | "onChunk"
>;

export function createBufferedMobileChunkDispatcher(
  handlers: BufferedChunkHandlers,
  flushMs = MOBILE_EXPLANATION_CHUNK_FLUSH_MS,
) {
  let pendingText = "";
  let flushTimer: ReturnType<typeof setTimeout> | null = null;

  const clearFlushTimer = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const flushPending = () => {
    if (!pendingText) return;
    const text = pendingText.slice(0, MOBILE_EXPLANATION_MAX_CHARS_PER_FLUSH);
    pendingText = pendingText.slice(MOBILE_EXPLANATION_MAX_CHARS_PER_FLUSH);
    if (handlers.isCurrent()) {
      handlers.onChunk(text);
    }
    if (pendingText) {
      scheduleFlush();
    }
  };

  const flushAllPending = () => {
    if (!pendingText) return;
    const text = pendingText;
    pendingText = "";
    if (handlers.isCurrent()) {
      handlers.onChunk(text);
    }
  };

  const flushNow = () => {
    clearFlushTimer();
    flushAllPending();
  };

  const scheduleFlush = () => {
    if (flushTimer) return;
    if (flushMs <= 0) {
      flushNow();
      return;
    }
    flushTimer = setTimeout(() => {
      flushTimer = null;
      flushPending();
    }, flushMs);
  };

  return {
    push(text: string) {
      if (!text) return;
      pendingText += text;
      scheduleFlush();
    },
    flushNow,
    cancel() {
      clearFlushTimer();
      pendingText = "";
    },
  };
}

export const buildExplanationSseOptions = (payload: ExplainWordPayload) => ({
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
  const chunkDispatcher = createBufferedMobileChunkDispatcher(handlers);

  const cleanup: WordExplanationCleanup = () => {
    if (closed) return;
    closed = true;
    chunkDispatcher.cancel();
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
        chunkDispatcher.push(parsed.content);
      } else if (parsed.type === "image_check") {
        if (parsed.suitable && parsed.image_prompt) {
          handlers.onImagePrompt(parsed.image_prompt);
        }
      } else if (parsed.type === "done") {
        chunkDispatcher.flushNow();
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
      chunkDispatcher.flushNow();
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
  const legacyDictionarySourceIds = useSettingsStore(
    (state) => state.enabledDictionarySourceIds,
  );
  const enabledDictionarySourceIds = useDictionarySourcePreferenceIds(
    legacyDictionarySourceIds,
  );
  return useSharedWordExplainer({
    ...options,
    streamExplanation: options.streamExplanation ?? streamMobileExplanation,
    prefetchExplanation: options.prefetchExplanation ?? prefetchMobileExplanation,
    deferDictionaryLookup: options.deferDictionaryLookup ?? true,
    defaultDictionarySourceMode:
      options.defaultDictionarySourceMode ?? "allReady",
    dictionarySourceIds:
      options.dictionarySourceIds ?? enabledDictionarySourceIds,
  });
}

export default useWordExplainer;
