// @vitest-environment jsdom

import React from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
const cacheMocks = vi.hoisted(() => {
  const cache = {};
  const reader = {};
  return { cache, reader, create: vi.fn(() => reader) };
});
vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => cacheMocks.cache,
}));

const sharedMocks = vi.hoisted(() => ({
  useActivitySource: vi.fn(),
  useWordExplainer: vi.fn(() => ({
    ready: true,
    conversation: { data: { messages: [], status: "idle" } },
    lookupObservationContext: null,
    selectedWord: null,
    recordLookupInteraction: vi.fn(),
  })),
}));

const globalStateMocks = vi.hoisted(() => ({
  settings: {
    enabledDictionarySourceIds: ["local_demo"],
  },
}));

const desktopRuntimeMocks = vi.hoisted(() => ({
  runtime: {
    isDesktop: true,
    desktopRuntimeMode: "local-only" as const,
  },
}));

const dictionaryApiMocks = vi.hoisted(() => ({
  listSources: vi.fn(),
  lookupSources: vi.fn(),
}));

vi.mock("@noquitlingo/shared", () => ({
  createCachedDictionaryReader: cacheMocks.create,
  useActivitySource: sharedMocks.useActivitySource,
  useWordExplainer: sharedMocks.useWordExplainer,
}));

vi.mock("../api/dictionary", () => ({
  dictionaryApi: dictionaryApiMocks,
}));

vi.mock("./useAiPermissions", () => ({
  useAiFeaturePermission: () => ({
    canUse: () => false,
    confirm: async () => false,
  }),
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

import { useWordExplainer } from "./useWordExplainer";

function Harness() {
  useWordExplainer();
  return null;
}

describe("web useWordExplainer Local-Only dictionary wiring", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
  });

  it("uses shared dictionary lookup and leaves persistence with the shared owner", () => {
    render(<Harness />);

    const call = (
      sharedMocks.useWordExplainer as unknown as {
        mock: { calls: Array<[unknown]> };
      }
    ).mock.calls.at(-1)?.[0] as {
      logLookups: boolean;
      dictionarySourceIds: string[];
      dictionaryReader: unknown;
      onLookupLogged: (payload: {
        lookupWord: string;
        selectedText: string;
        contextSentence: string;
        sourceType: string;
        sourceId: string;
      }) => void;
      streamExplanation?: unknown;
      prefetchExplanation?: unknown;
      contextualLookupStreamClient?: unknown;
    };

    expect(call.logLookups).toBeUndefined();
    expect(call.dictionarySourceIds).toEqual(["local_demo"]);

    expect(call.dictionaryReader).toBe(cacheMocks.reader);
    expect(cacheMocks.create).toHaveBeenCalledWith(
      cacheMocks.cache,
      expect.any(Function),
    );

    expect(call.onLookupLogged).toBeUndefined();

    expect(call.streamExplanation).toEqual(expect.any(Function));
    expect(call.prefetchExplanation).toEqual(expect.any(Function));
    expect(call.contextualLookupStreamClient).toEqual(expect.any(Object));
  });
});
