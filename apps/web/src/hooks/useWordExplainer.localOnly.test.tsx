// @vitest-environment jsdom

import React from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sharedMocks = vi.hoisted(() => ({
  useWordExplainer: vi.fn(() => ({ ready: true })),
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

const localLearningEventMocks = vi.hoisted(() => ({
  recordDesktopLocalLookupEvent: vi.fn(),
}));

vi.mock("@lumoralingo/shared", () => ({
  useWordExplainer: sharedMocks.useWordExplainer,
}));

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

vi.mock("../utils/localLearningEvents", () => localLearningEventMocks);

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
    localLearningEventMocks.recordDesktopLocalLookupEvent.mockResolvedValue(
      true,
    );
  });

  it("uses shared dictionary lookup and local lookup logging", async () => {
    render(<Harness />);

    const call = (
      sharedMocks.useWordExplainer as unknown as {
        mock: { calls: Array<[unknown]> };
      }
    ).mock.calls.at(-1)?.[0] as {
      logLookups: boolean;
      dictionarySourceIds: string[];
      dictionaryLookupClient: {
        listSources: () => Promise<unknown>;
        lookupSources: (
          word: string,
          sourceIds?: string[],
        ) => Promise<unknown>;
      };
      onLookupLogged: (payload: {
        lookupWord: string;
        selectedText: string;
        contextSentence: string;
        sourceType: string;
        sourceId: string;
      }) => void;
      streamExplanation: (
        payload: {
          text: string;
          sentence: string;
          style: string;
        },
        handlers: {
          onChunk: (text: string) => void;
          onImagePrompt: (prompt: string) => void;
          onDone: () => void;
          onError: (error: unknown) => void;
          isCurrent: () => boolean;
        },
      ) => Promise<void>;
      prefetchExplanation: (payload: {
        text: string;
        sentence: string;
        style: string;
      }) => Promise<void>;
    };

    expect(call.logLookups).toBe(false);
    expect(call.dictionarySourceIds).toEqual(["local_demo"]);

    await call.dictionaryLookupClient.listSources();
    expect(dictionaryApiMocks.listSources).toHaveBeenCalled();

    await call.dictionaryLookupClient.lookupSources("offline", ["local_demo"]);
    expect(dictionaryApiMocks.lookupSources).toHaveBeenCalledWith("offline", [
      "local_demo",
    ]);

    call.onLookupLogged({
      lookupWord: "offline",
      selectedText: "offline",
      contextSentence: "Offline lookup works.",
      sourceType: "plain_text",
      sourceId: "local-unit-1",
    });

    expect(
      localLearningEventMocks.recordDesktopLocalLookupEvent,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceType: "plain_text",
        sourceId: "local-unit-1",
        word: "offline",
      }),
    );

    const chunks: string[] = [];
    const onDone = vi.fn();
    await call.streamExplanation(
      { text: "offline", sentence: "Offline lookup works.", style: "default" },
      {
        onChunk: (text) => chunks.push(text),
        onImagePrompt: vi.fn(),
        onDone,
        onError: vi.fn(),
        isCurrent: () => true,
      },
    );
    await expect(
      call.prefetchExplanation({
        text: "offline",
        sentence: "Offline lookup works.",
        style: "default",
      }),
    ).resolves.toBeUndefined();

    expect(chunks.join("")).toContain(
      "AI explanations require a configured AI provider adapter",
    );
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
