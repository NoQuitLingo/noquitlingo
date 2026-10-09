import React from "react";
import { render } from "@testing-library/react";
import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";
import { beforeEach, describe, expect, it, vi } from "vitest";

const activityProbe = createCurrentActivityTestProbe();
const cacheMocks = vi.hoisted(() => {
  const cache = {};
  const reader = {};
  return { cache, reader, create: vi.fn(() => reader) };
});
vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => cacheMocks.cache,
}));

const sharedMocks = vi.hoisted(() => ({
  buildLookupAnalytics: vi.fn(() => null as Record<string, unknown> | null),
  useWordExplainer: vi.fn(),
}));

const deviceMocks = vi.hoisted(() => ({
  supported: false,
  catalog: undefined as undefined | { sources: Array<{ enabled: boolean }> },
}));
vi.mock("@lumoralingo/shared/local-dictionaries/view-model", () => ({
  useDeviceDictionaryCatalog: () => ({
    data: { ...deviceMocks, lookupPolicy: "selected-online" },
  }),
}));

const activityMocks = vi.hoisted(() => ({
  useActivitySource: vi.fn(),
}));

const apiClientMocks = vi.hoisted(() => ({
  setLexicalMastery: vi.fn(),
}));

const globalStateMocks = vi.hoisted(() => ({
  settings: {
    enabledDictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
    contextualLookupMaxTurns: 8,
  },
}));

const desktopRuntimeMocks = vi.hoisted(() => ({
  runtime: null as null | {
    isDesktop: boolean;
    desktopRuntimeMode: "unset" | "cloud" | "local-only" | "self-hosted";
  },
}));

const dictionaryApiMocks = vi.hoisted(() => ({
  listSources: vi.fn(),
  lookupSources: vi.fn(),
}));

const analyticsMocks = vi.hoisted(() => ({
  trackEvent: vi.fn(),
}));

vi.mock("@lumoralingo/shared", () => ({
  createCachedDictionaryReader: cacheMocks.create,
  buildLookupObservationAnalyticsEvent: sharedMocks.buildLookupAnalytics,
  useWordExplainer: sharedMocks.useWordExplainer,
}));

vi.mock("../utils/currentActivity", () => activityMocks);
vi.mock("../api/client", () => apiClientMocks);

vi.mock("../api/dictionary", () => ({
  dictionaryApi: dictionaryApiMocks,
}));

vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: {
      settings: globalStateMocks.settings,
    },
  }),
}));

vi.mock("../context/DesktopRuntimeContext", () => ({
  useOptionalDesktopRuntime: () => desktopRuntimeMocks.runtime,
}));

vi.mock("../utils/analyticsTracker", () => analyticsMocks);

import { useWordExplainer } from "./useWordExplainer";

let latestExplainer: ReturnType<typeof useWordExplainer> | null = null;

function Harness({
  options = {},
}: {
  options?: Parameters<typeof useWordExplainer>[0];
}) {
  const explainer = useWordExplainer(options);
  React.useEffect(() => {
    latestExplainer = explainer;
    return () => {
      if (latestExplainer === explainer) latestExplainer = null;
    };
  }, [explainer]);
  return null;
}

describe("web useWordExplainer", () => {
  beforeEach(() => {
    sharedMocks.useWordExplainer.mockReset();
    sharedMocks.useWordExplainer.mockReturnValue({
      selectedWord: null,
      lookupPolicy: "selected-online",
      lookupObservationContext: null,
      activeInspectorSection: "dictionary",
      explainStyle: "default",
      isExplaining: false,
      isGeneratingImage: false,
      generatedImage: null,
      recordLookupInteraction: vi.fn(),
      conversation: { data: { messages: [], status: "idle" } },
    });
    sharedMocks.buildLookupAnalytics.mockReset();
    sharedMocks.buildLookupAnalytics.mockReturnValue(null);
    activityMocks.useActivitySource.mockClear();
    activityProbe.clear();
    apiClientMocks.setLexicalMastery.mockReset();
    latestExplainer = null;
    deviceMocks.supported = false;
    deviceMocks.catalog = undefined;
    globalStateMocks.settings = {
      enabledDictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
      contextualLookupMaxTurns: 8,
    };
    desktopRuntimeMocks.runtime = null;
    dictionaryApiMocks.listSources.mockReset();
    dictionaryApiMocks.lookupSources.mockReset();
    analyticsMocks.trackEvent.mockReset();
  });

  it("injects enabled dictionary sources and follow-up limit from web settings", () => {
    render(<Harness options={{ logLookups: false }} />);

    expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({
        logLookups: false,
        dictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
        contextualLookupMaxTurns: 8,
      }),
    );
  });

  it.each([
    ["local-only", false, undefined, false],
    ["selected-online", false, undefined, true],
    ["selected-online", true, undefined, false],
    ["selected-online", true, { sources: [{ enabled: true }] }, false],
    ["selected-online", true, { sources: [{ enabled: false }] }, true],
  ] as const)(
    "fences automatic lookup audio for policy %s and device state %s/%s",
    (policy, supported, catalog, allowed) => {
      deviceMocks.supported = supported;
      deviceMocks.catalog = catalog
        ? { sources: [...catalog.sources] }
        : undefined;
      sharedMocks.useWordExplainer.mockReturnValue({
        ...sharedMocks.useWordExplainer.getMockImplementation()?.(),
        lookupPolicy: policy,
      });
      render(<Harness />);
      expect(latestExplainer?.automaticLookupAudioAllowed).toBe(allowed);
    },
  );

  it("keeps an explicitly supplied follow-up limit", () => {
    render(<Harness options={{ contextualLookupMaxTurns: 3 }} />);

    expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({ contextualLookupMaxTurns: 3 }),
    );
  });

  it("keeps explicitly supplied dictionary sources", () => {
    render(
      <Harness
        options={{
          dictionarySourceIds: ["custom_dictionary"],
        }}
      />,
    );

    expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({
        dictionarySourceIds: ["custom_dictionary"],
      }),
    );
  });

  it("maps content-free follow-up telemetry and preserves the caller observer", () => {
    const observer = vi.fn();
    render(<Harness options={{ onContextualLookupTelemetry: observer }} />);
    const passedOptions = (
      sharedMocks.useWordExplainer as unknown as {
        mock: { calls: Array<[unknown]> };
      }
    ).mock.calls.at(-1)?.[0] as {
      onContextualLookupTelemetry: (event: {
        name: "contextual_lookup_follow_up_completed";
        sceneKind: "reading";
        turnIndex: number;
        isRetry: boolean;
        durationMs: number;
        responseChars: number;
      }) => void;
    };
    const event = {
      name: "contextual_lookup_follow_up_completed" as const,
      sceneKind: "reading" as const,
      turnIndex: 2,
      isRetry: false,
      durationMs: 300,
      responseChars: 90,
    };

    passedOptions.onContextualLookupTelemetry(event);

    expect(analyticsMocks.trackEvent).toHaveBeenCalledWith({
      event_name: event.name,
      module: "contextual_lookup",
      action: "complete_follow_up",
      source: "web",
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
    expect(observer).toHaveBeenCalledWith(event);
  });

  it("projects lookup observations to Current Activity and platform analytics", () => {
    const observer = vi.fn();
    const analyticsEvent = { event_name: "lookup_section_viewed" };
    sharedMocks.buildLookupAnalytics.mockReturnValueOnce(analyticsEvent);
    render(<Harness options={{ onLookupObservation: observer }} />);
    const passedOptions = sharedMocks.useWordExplainer.mock.calls.at(
      -1,
    )?.[0] as {
      onLookupObservation: (observation: Record<string, unknown>) => void;
    };
    const observation = {
      type: "section_viewed",
      inspectorSessionId: "lookup-session-1",
      sequence: 1,
      observedAt: new Date().toISOString(),
      sceneKind: "reading",
      term: "private term",
      section: "usages",
    };

    passedOptions.onLookupObservation(observation);

    expect(activityProbe.getContext().recent).toContainEqual(
      expect.objectContaining({
        type: "lookup.section_viewed.v1",
        domain: "lookup",
        payload: expect.objectContaining({ section: "usages" }),
      }),
    );
    expect(sharedMocks.buildLookupAnalytics).toHaveBeenCalledWith(
      observation,
      "web",
    );
    expect(analyticsMocks.trackEvent).toHaveBeenCalledWith(analyticsEvent);
    expect(observer).toHaveBeenCalledWith(observation);
  });

  it("enrolls a selected term before recording the successful outcome", async () => {
    const recordLookupInteraction = vi.fn();
    sharedMocks.useWordExplainer.mockReturnValueOnce({
      selectedWord: null,
      lookupObservationContext: null,
      activeInspectorSection: "dictionary",
      explainStyle: "default",
      isExplaining: false,
      isGeneratingImage: false,
      generatedImage: null,
      recordLookupInteraction,
      conversation: { data: { messages: [], status: "idle" } },
    });
    apiClientMocks.setLexicalMastery.mockResolvedValueOnce({});
    render(<Harness />);

    await latestExplainer?.addToReview(" tenacious ");

    expect(apiClientMocks.setLexicalMastery).toHaveBeenCalledWith({
      text: "tenacious",
      mastered: false,
    });
    expect(recordLookupInteraction).toHaveBeenCalledWith({
      type: "vocabulary_review_enrolled",
    });
  });

  it("keeps shared lookup persistence and the caller observer in Local-Only mode", () => {
    desktopRuntimeMocks.runtime = {
      isDesktop: true,
      desktopRuntimeMode: "local-only",
    };
    dictionaryApiMocks.listSources.mockResolvedValue({
      items: [
        {
          source_id: "local_demo",
          display_name: "Local Demo",
          kind: "local",
          format: "runtime-db",
          status: "ready",
          capabilities: ["entry"],
          artifact_version: 1,
        },
      ],
    });
    dictionaryApiMocks.lookupSources.mockResolvedValue({
      word: "offline",
      found: true,
      results: [],
    });
    const onLookupLogged = vi.fn();
    render(<Harness options={{ onLookupLogged }} />);

    const call = (
      sharedMocks.useWordExplainer as unknown as {
        mock: { calls: Array<[unknown]> };
      }
    ).mock.calls.at(-1)?.[0];
    expect(call).toBeTruthy();
    const passedOptions = call as NonNullable<typeof call> & {
      dictionaryReader: unknown;
      onLookupLogged: (payload: {
        lookupWord: string;
        selectedText: string;
        contextSentence: string;
        sourceType: string;
        sourceId: string;
      }) => void;
    };
    expect(passedOptions).toEqual(
      expect.objectContaining({
        dictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
        dictionaryReader: cacheMocks.reader,
        onLookupLogged,
      }),
    );

    expect(cacheMocks.create).toHaveBeenCalledWith(
      cacheMocks.cache,
      expect.any(Function),
    );

    passedOptions.onLookupLogged({
      lookupWord: "offline",
      selectedText: "offline",
      contextSentence: "Offline lookup works.",
      sourceType: "plain_text",
      sourceId: "local-unit-1",
    });
    expect(passedOptions).not.toHaveProperty("logLookups", false);
    expect(onLookupLogged).toHaveBeenCalledOnce();
    expect(onLookupLogged).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "plain_text",
        sourceId: "local-unit-1",
        lookupWord: "offline",
      }),
    );
  });
});
