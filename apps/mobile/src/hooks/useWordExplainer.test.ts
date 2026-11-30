import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const activityProbe = createCurrentActivityTestProbe();

describe("mobile explanation prefetch", () => {
  it.each(["http", "sse"] as const)(
    "propagates a typed %s usage denial to the prefetch owner",
    async (transport) => {
      useWordExplainer();
      const prefetch = vi.mocked(useSharedWordExplainer).mock.calls[0][0]!
        .prefetchExplanation!;
      const failure = {
        code: "usage.quota_exhausted",
        params: { feature: "text_ai", available_actions: ["purchase"] },
      };
      vi.mocked(authFetch).mockResolvedValue(
        transport === "http"
          ? Response.json(
              { error: failure.code, params: failure.params },
              { status: 429 },
            )
          : new Response(
              `data: ${JSON.stringify({ type: "error", ...failure })}\n\n`,
            ),
      );
      await expect(
        prefetch({
          text: "opaque",
          sentence: "It was opaque.",
          style: "default",
          learning_language: "en",
          explanation_locale: "zh-CN",
        }),
      ).rejects.toMatchObject({
        code: "usage.quota_exhausted",
        retryable: false,
        params: { feature: "text_ai" },
      });
    },
  );
});

const haptics = vi.hoisted(() => ({ play: vi.fn() }));
vi.mock("../lib/mobileHaptics", () => ({ playMobileHaptic: haptics.play }));

const lookupCaptureMocks = vi.hoisted(() => ({
  buildAnalytics: vi.fn(() => null as Record<string, unknown> | null),
  createDictionaryReader: vi.fn(() => ({})),
}));
vi.mock("../features/ai-consent/useAiPermissions", () => ({
  useAiFeaturePermission: () => ({ allowed: true, canUse: () => true }),
}));
vi.mock("../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({}),
}));

vi.mock("@lumoralingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/api")>()),
  authFetch: vi.fn(),
  authService: { captureRuntimeGuard: () => () => true },
  lexicalMasteryApi: { set: vi.fn() },
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useCallback: <T>(callback: T) => callback,
    useEffect: () => undefined,
    useMemo: <T>(factory: () => T) => factory(),
    useRef: <T>(initialValue: T) => ({ current: initialValue }),
  };
});

vi.mock("@lumoralingo/shared", () => ({
  createCachedDictionaryReader: lookupCaptureMocks.createDictionaryReader,
  buildLookupObservationAnalyticsEvent: lookupCaptureMocks.buildAnalytics,
  useWordExplainer: vi.fn(),
}));

vi.mock("../currentActivity/useFocusedActivitySource", () => ({
  useFocusedActivitySource: vi.fn(),
}));
// This file invokes the platform transport wrapper without a React renderer;
// the independent device catalog hook has mounted-hook coverage in shared.
const deviceMocks = vi.hoisted(() => ({
  supported: false,
  catalog: undefined as undefined | { sources: Array<{ enabled: boolean }> },
}));
vi.mock("@lumoralingo/shared/local-dictionaries/view-model", () => ({
  useDeviceDictionaryCatalog: () => ({
    data: { ...deviceMocks, lookupPolicy: "selected-online" },
  }),
}));

const storeMockState = vi.hoisted(() => ({
  enabledDictionarySourceIds: ["local_ldoce"],
  contextualLookupMaxTurns: 7,
}));
const eventSourceMockState = vi.hoisted(() => ({
  instances: [] as any[],
}));
const analyticsMocks = vi.hoisted(() => ({
  trackEvent: vi.fn(),
}));

vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: (selector: (state: any) => unknown) =>
    selector({
      enabledDictionarySourceIds: storeMockState.enabledDictionarySourceIds,
      contextualLookupMaxTurns: storeMockState.contextualLookupMaxTurns,
    }),
}));

vi.mock("react-native-sse", () => ({
  default: class MockEventSource {
    private listeners = new Map<string, Array<(event: any) => void>>();

    constructor() {
      eventSourceMockState.instances.push(this);
    }

    addEventListener(type: string, listener: (event: any) => void) {
      const listeners = this.listeners.get(type) || [];
      listeners.push(listener);
      this.listeners.set(type, listeners);
    }

    removeAllEventListeners() {
      this.listeners.clear();
    }

    close() {}

    emit(type: string, event: any) {
      this.listeners.get(type)?.forEach((listener) => listener(event));
    }
  },
}));

vi.mock("../lib/authenticatedSse", () => ({
  buildAuthenticatedSseOptions: vi.fn(),
  buildCachedAuthenticatedSseOptions: vi.fn(),
}));

vi.mock("../lib/platform-init", () => ({
  getApiBaseUrl: () => "http://127.0.0.1:8000",
}));

vi.mock("../utils/analyticsTracker", () => analyticsMocks);

import {
  buildExplanationSseOptions,
  createBufferedMobileChunkDispatcher,
  createStoreBackedExplanationStreamer,
  useWordExplainer,
} from "./useWordExplainer";
import { authFetch, lexicalMasteryApi } from "@lumoralingo/api";
import { useWordExplainer as useSharedWordExplainer } from "@lumoralingo/shared";
import {
  buildAuthenticatedSseOptions,
  buildCachedAuthenticatedSseOptions,
} from "../lib/authenticatedSse";
import { createMobileExplanationStore } from "../contextualLookup/mobileExplanationStore";

beforeEach(() => {
  vi.clearAllMocks();
  activityProbe.clear();
  vi.mocked(useSharedWordExplainer).mockReturnValue({
    selectedWord: null,
    lookupObservationContext: null,
    activeInspectorSection: "dictionary",
    explainStyle: "default",
    isExplaining: false,
    isGeneratingImage: false,
    generatedImage: null,
    recordLookupInteraction: vi.fn(),
    conversation: { data: { messages: [], status: "idle" } },
  } as unknown as ReturnType<typeof useSharedWordExplainer>);
  deviceMocks.supported = false;
  deviceMocks.catalog = undefined;
  storeMockState.enabledDictionarySourceIds = ["local_ldoce"];
  storeMockState.contextualLookupMaxTurns = 7;
  eventSourceMockState.instances = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("mobile useWordExplainer wrapper", () => {
  it.each([
    ["local-only", false, undefined, false],
    ["selected-online", false, undefined, true],
    ["selected-online", true, undefined, true],
    ["selected-online", true, { sources: [{ enabled: true }] }, true],
    ["selected-online", true, { sources: [{ enabled: false }] }, true],
  ] as const)(
    "keeps explicit caller policy %s independent of device state %s/%s",
    (policy, supported, catalog, allowed) => {
      deviceMocks.supported = supported;
      deviceMocks.catalog = catalog
        ? { sources: [...catalog.sources] }
        : undefined;
      vi.mocked(useSharedWordExplainer).mockReturnValue({
        ...vi.mocked(useSharedWordExplainer).getMockImplementation()?.(),
        lookupPolicy: policy,
      } as unknown as ReturnType<typeof useSharedWordExplainer>);
      expect(useWordExplainer().automaticLookupAudioAllowed).toBe(allowed);
    },
  );
  it("passes the account settings dictionary source selection and follow-up limit", () => {
    useWordExplainer({ logLookups: false });

    expect(useSharedWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({
        logLookups: false,
        deferDictionaryLookup: false,
        dictionarySourceIds: ["local_ldoce"],
        contextualLookupMaxTurns: 7,
      }),
    );
  });

  it("keeps an explicitly supplied follow-up limit", () => {
    useWordExplainer({ contextualLookupMaxTurns: 3 });

    expect(useSharedWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({ contextualLookupMaxTurns: 3 }),
    );
  });

  it("passes an unset legacy account selection so shared lookup can use default sources", () => {
    storeMockState.enabledDictionarySourceIds = [];

    useWordExplainer({ logLookups: false });

    expect(useSharedWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({
        dictionarySourceIds: undefined,
      }),
    );
  });

  it("preserves an explicitly supplied empty selection", () => {
    useWordExplainer({ dictionarySourceIds: [] });
    expect(useSharedWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({ dictionarySourceIds: [] }),
    );
  });

  it("maps content-free follow-up telemetry and preserves the caller observer", () => {
    const observer = vi.fn();
    useWordExplainer({ onContextualLookupTelemetry: observer });
    const passedOptions = vi
      .mocked(useSharedWordExplainer)
      .mock.calls.at(-1)?.[0];
    const event = {
      name: "contextual_lookup_follow_up_failed" as const,
      sceneKind: "pdf" as const,
      turnIndex: 1,
      isRetry: true,
      durationMs: 250,
      errorCode: "network_error" as const,
    };

    passedOptions?.onContextualLookupTelemetry?.(event);

    expect(analyticsMocks.trackEvent).toHaveBeenCalledWith({
      event_name: event.name,
      module: "contextual_lookup",
      action: "fail_follow_up",
      duration_ms: 250,
      error_code: "network_error",
      event_version: 1,
      attributes: {
        scene_kind: "pdf",
        turn_index: 1,
        is_retry: true,
      },
    });
    expect(observer).toHaveBeenCalledWith(event);
  });

  it("keeps completed follow-up analytics content-free", () => {
    useWordExplainer();
    const passedOptions = vi
      .mocked(useSharedWordExplainer)
      .mock.calls.at(-1)?.[0];
    const event = {
      name: "contextual_lookup_follow_up_completed" as const,
      sceneKind: "reading" as const,
      turnIndex: 2,
      isRetry: false,
      durationMs: 300,
      responseChars: 90,
    };

    passedOptions?.onContextualLookupTelemetry?.(event);

    expect(analyticsMocks.trackEvent).toHaveBeenCalledWith({
      event_name: "contextual_lookup_follow_up_completed",
      module: "contextual_lookup",
      action: "complete_follow_up",
      duration_ms: 300,
      error_code: undefined,
      event_version: 1,
      attributes: {
        scene_kind: "reading",
        turn_index: 2,
        is_retry: false,
        response_chars: 90,
      },
    });
  });

  it("projects lookup observations to Current Activity and content-free analytics", () => {
    const observer = vi.fn();
    const analyticsEvent = { event_name: "lookup_section_viewed" };
    lookupCaptureMocks.buildAnalytics.mockReturnValueOnce(analyticsEvent);
    useWordExplainer({ onLookupObservation: observer });
    const passedOptions = vi
      .mocked(useSharedWordExplainer)
      .mock.calls.at(-1)?.[0];
    const observation = {
      type: "section_viewed" as const,
      inspectorSessionId: "lookup-session-1",
      sequence: 1,
      observedAt: new Date().toISOString(),
      sceneKind: "pdf" as const,
      term: "private term",
      section: "history" as const,
    };

    passedOptions?.onLookupObservation?.(observation);

    expect(activityProbe.getContext().recent).toContainEqual(
      expect.objectContaining({
        type: "lookup.section_viewed.v1",
        domain: "lookup",
        payload: expect.objectContaining({ section: "history" }),
      }),
    );
    expect(lookupCaptureMocks.buildAnalytics).toHaveBeenCalledWith(
      observation,
      "mobile",
    );
    expect(analyticsMocks.trackEvent).toHaveBeenCalledWith(analyticsEvent);
    expect(observer).toHaveBeenCalledWith(observation);
  });

  it("records review enrollment only after the mastery mutation succeeds", async () => {
    const recordLookupInteraction = vi.fn();
    vi.mocked(useSharedWordExplainer).mockReturnValueOnce({
      selectedWord: null,
      lookupObservationContext: null,
      activeInspectorSection: "dictionary",
      explainStyle: "default",
      isExplaining: false,
      isGeneratingImage: false,
      generatedImage: null,
      recordLookupInteraction,
      conversation: { data: { messages: [], status: "idle" } },
    } as unknown as ReturnType<typeof useSharedWordExplainer>);
    vi.mocked(lexicalMasteryApi.set).mockResolvedValueOnce({
      canonical_text: "tenacious",
    } as never);

    const explainer = useWordExplainer();
    haptics.play.mockClear();
    await explainer.addToReview(" tenacious ");
    expect(haptics.play).toHaveBeenCalledExactlyOnceWith(
      "confirm",
      expect.any(Function),
    );

    expect(lexicalMasteryApi.set).toHaveBeenCalledWith({
      text: "tenacious",
      mastered: false,
    });
    expect(recordLookupInteraction).toHaveBeenCalledWith({
      type: "vocabulary_review_enrolled",
    });
  });

  it("returns cleanup before auth resolves for the initial explanation", async () => {
    vi.useFakeTimers();
    vi.mocked(buildCachedAuthenticatedSseOptions).mockReturnValue(null);
    let resolveAuth!: (value: any) => void;
    vi.mocked(buildAuthenticatedSseOptions).mockReturnValue(
      new Promise((resolve) => {
        resolveAuth = resolve;
      }),
    );
    const onError = vi.fn();

    useWordExplainer({ logLookups: false });
    const streamExplanation = vi.mocked(useSharedWordExplainer).mock.calls[0][0]
      .streamExplanation!;
    const cleanup = streamExplanation(
      {
        text: "cancelled",
        sentence: "This request closes before auth.",
        style: "default",
        learning_language: "en",
        explanation_locale: "zh-CN",
      },
      {
        isCurrent: () => true,
        onChunk: vi.fn(),
        onDone: vi.fn(),
        onError,
        onImagePrompt: vi.fn(),
      },
    );

    expect(typeof cleanup).toBe("function");
    if (typeof cleanup === "function") cleanup();
    resolveAuth({ headers: {} });
    await Promise.resolve();
    await Promise.resolve();
    vi.advanceTimersByTime(15_000);
    expect(eventSourceMockState.instances).toHaveLength(0);
    expect(onError).not.toHaveBeenCalled();
  });

  it("fails an initial explanation when authentication never resolves", async () => {
    vi.useFakeTimers();
    vi.mocked(buildCachedAuthenticatedSseOptions).mockReturnValue(null);
    let resolveAuth!: (value: any) => void;
    vi.mocked(buildAuthenticatedSseOptions).mockReturnValue(
      new Promise((resolve) => {
        resolveAuth = resolve;
      }),
    );
    const onDone = vi.fn();
    const onError = vi.fn();

    useWordExplainer({ logLookups: false });
    const streamExplanation = vi.mocked(useSharedWordExplainer).mock.calls[0][0]
      .streamExplanation!;
    streamExplanation(
      {
        text: "stalled auth",
        sentence: "Authentication never finishes for this explanation.",
        style: "default",
        learning_language: "en",
        explanation_locale: "zh-CN",
      },
      {
        isCurrent: () => true,
        onChunk: vi.fn(),
        onDone,
        onError,
        onImagePrompt: vi.fn(),
      },
    );

    vi.advanceTimersByTime(15_000);
    resolveAuth({ headers: {} });
    await Promise.resolve();
    await Promise.resolve();
    expect(eventSourceMockState.instances).toHaveLength(0);
    expect(onDone).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Initial AI explanation connection timed out. Please try again.",
      }),
    );
  });

  it("fails an initial explanation when the native SSE connection never opens", () => {
    vi.useFakeTimers();
    vi.mocked(buildCachedAuthenticatedSseOptions).mockImplementation(
      (options: any) => options,
    );
    const onDone = vi.fn();
    const onError = vi.fn();

    useWordExplainer({ logLookups: false });
    const streamExplanation = vi.mocked(useSharedWordExplainer).mock.calls[0][0]
      .streamExplanation!;
    streamExplanation(
      {
        text: "stalled phrase",
        sentence: "This explanation never establishes a connection.",
        style: "default",
        learning_language: "en",
        explanation_locale: "zh-CN",
      },
      {
        isCurrent: () => true,
        onChunk: vi.fn(),
        onDone,
        onError,
        onImagePrompt: vi.fn(),
      },
    );

    expect(eventSourceMockState.instances).toHaveLength(1);
    vi.advanceTimersByTime(14_999);
    expect(onError).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onDone).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(
      expect.objectContaining({
        message:
          "Initial AI explanation connection timed out. Please try again.",
      }),
    );
  });

  it("disarms the connection deadline after native SSE opens", () => {
    vi.useFakeTimers();
    vi.mocked(buildCachedAuthenticatedSseOptions).mockImplementation(
      (options: any) => options,
    );
    const onError = vi.fn();

    useWordExplainer({ logLookups: false });
    const streamExplanation = vi.mocked(useSharedWordExplainer).mock.calls[0][0]
      .streamExplanation!;
    const cleanup = streamExplanation(
      {
        text: "connected phrase",
        sentence: "This explanation establishes its connection in time.",
        style: "default",
        learning_language: "en",
        explanation_locale: "zh-CN",
      },
      {
        isCurrent: () => true,
        onChunk: vi.fn(),
        onDone: vi.fn(),
        onError,
        onImagePrompt: vi.fn(),
      },
    );

    eventSourceMockState.instances[0].emit("open", { type: "open" });
    vi.advanceTimersByTime(15_000);
    expect(onError).not.toHaveBeenCalled();
    if (typeof cleanup === "function") cleanup();
  });

  it("coalesces SSE chunks that all arrive before the completion event", async () => {
    vi.useFakeTimers();
    vi.mocked(buildCachedAuthenticatedSseOptions).mockImplementation(
      (options: any) => options,
    );
    const onChunk = vi.fn();
    const onDone = vi.fn();

    useWordExplainer({ logLookups: false });
    const streamExplanation = vi.mocked(useSharedWordExplainer).mock.calls[0][0]
      .streamExplanation!;
    await streamExplanation(
      {
        text: "cached phrase",
        sentence: "This cached phrase has already been explained.",
        style: "default",
        learning_language: "en",
        explanation_locale: "zh-CN",
      },
      {
        isCurrent: () => true,
        onChunk,
        onDone,
        onError: vi.fn(),
        onImagePrompt: vi.fn(),
      },
    );

    const eventSource = eventSourceMockState.instances[0];
    eventSource.emit("message", {
      data: JSON.stringify({ type: "chunk", content: "a".repeat(70) }),
    });
    eventSource.emit("message", {
      data: JSON.stringify({ type: "chunk", content: "b".repeat(70) }),
    });
    eventSource.emit("message", {
      data: JSON.stringify({ type: "done" }),
    });

    expect(onChunk).not.toHaveBeenCalled();
    expect(onDone).not.toHaveBeenCalled();

    vi.advanceTimersByTime(30);
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith("a".repeat(70) + "b".repeat(70));
    expect(onDone).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60);
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe("createStoreBackedExplanationStreamer", () => {
  it("publishes live chunks to the leaf store and commits once upstream", () => {
    const store = createMobileExplanationStore();
    const snapshots: string[] = [];
    store.subscribe(() => snapshots.push(store.getSnapshot()));
    const onChunk = vi.fn();
    const onDone = vi.fn();
    const streamer = createStoreBackedExplanationStreamer(
      (_payload, handlers) => {
        handlers.onChunk("One ");
        handlers.onChunk("two");
        handlers.onDone();
      },
      store,
    );

    streamer(
      {
        text: "term",
        sentence: "One sentence.",
        style: "default",
        learning_language: "en",
        explanation_locale: "zh-CN",
      },
      {
        isCurrent: () => true,
        onChunk,
        onDone,
        onError: vi.fn(),
        onImagePrompt: vi.fn(),
        responseId: "generation-1",
      },
    );

    expect(store.getResponseId()).toBe("generation-1");
    expect(snapshots).toEqual(["One ", "One two"]);
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith("One two");
    expect(onDone).toHaveBeenCalledTimes(1);
  });

  it("does not publish or commit stale request chunks", () => {
    const store = createMobileExplanationStore();
    const onChunk = vi.fn();
    const streamer = createStoreBackedExplanationStreamer(
      (_payload, handlers) => {
        handlers.onChunk("stale");
        handlers.onDone();
      },
      store,
    );

    streamer(
      {
        text: "term",
        sentence: "One sentence.",
        style: "default",
        learning_language: "en",
        explanation_locale: "zh-CN",
      },
      {
        isCurrent: () => false,
        onChunk,
        onDone: vi.fn(),
        onError: vi.fn(),
        onImagePrompt: vi.fn(),
      },
    );

    expect(store.getSnapshot()).toBe("");
    expect(onChunk).not.toHaveBeenCalled();
  });
});

describe("createBufferedMobileChunkDispatcher", () => {
  it("coalesces a fast completed response instead of creating a render backlog", () => {
    vi.useFakeTimers();
    const onChunk = vi.fn();
    const onDrained = vi.fn();

    const dispatcher = createBufferedMobileChunkDispatcher(
      {
        isCurrent: () => true,
        onChunk,
      },
      30,
    );

    dispatcher.push("a".repeat(70));
    dispatcher.push("b".repeat(70));
    dispatcher.finish(onDrained);

    expect(onChunk).not.toHaveBeenCalled();
    expect(onDrained).not.toHaveBeenCalled();

    vi.advanceTimersByTime(30);
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenLastCalledWith("a".repeat(70) + "b".repeat(70));
    expect(onDrained).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60);
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onDrained).toHaveBeenCalledTimes(1);
  });

  it("coalesces rapid chunks while preserving later live updates", () => {
    vi.useFakeTimers();
    const onChunk = vi.fn();

    const dispatcher = createBufferedMobileChunkDispatcher(
      {
        isCurrent: () => true,
        onChunk,
      },
      50,
    );

    dispatcher.push("a".repeat(70));
    dispatcher.push("b".repeat(10));

    expect(onChunk).not.toHaveBeenCalled();

    vi.advanceTimersByTime(49);
    expect(onChunk).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenLastCalledWith("a".repeat(70) + "b".repeat(10));

    dispatcher.push("later live chunk");
    vi.advanceTimersByTime(49);
    expect(onChunk).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    expect(onChunk).toHaveBeenCalledTimes(2);
    expect(onChunk).toHaveBeenLastCalledWith("later live chunk");
  });

  it("flushes pending chunks before stream completion", () => {
    vi.useFakeTimers();
    const onChunk = vi.fn();

    const dispatcher = createBufferedMobileChunkDispatcher(
      {
        isCurrent: () => true,
        onChunk,
      },
      50,
    );

    dispatcher.push("final chunk");
    dispatcher.flushNow();

    expect(onChunk).toHaveBeenCalledTimes(1);
    expect(onChunk).toHaveBeenCalledWith("final chunk");

    vi.advanceTimersByTime(50);
    expect(onChunk).toHaveBeenCalledTimes(1);
  });
});

describe("buildExplanationSseOptions", () => {
  it("starts the native SSE connection without react-native-sse's default delay", () => {
    const options = buildExplanationSseOptions({
      text: "phrase",
      sentence: "A sentence with the phrase.",
      style: "default",
      learning_language: "en",
      explanation_locale: "zh-CN",
    });

    expect(options.pollingInterval).toBe(0);
    expect(options.timeoutBeforeConnection).toBe(0);
  });
});
