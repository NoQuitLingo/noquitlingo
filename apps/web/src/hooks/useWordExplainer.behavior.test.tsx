import React from "react";
import { render } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const sharedMocks = vi.hoisted(() => ({
  useWordExplainer: vi.fn(() => ({ ready: true })),
}));

const globalStateMocks = vi.hoisted(() => ({
  settings: {
    enabledDictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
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

function Harness({
  options = {},
}: {
  options?: Parameters<typeof useWordExplainer>[0];
}) {
  useWordExplainer(options);
  return null;
}

describe("web useWordExplainer", () => {
  beforeEach(() => {
    sharedMocks.useWordExplainer.mockClear();
    globalStateMocks.settings = {
      enabledDictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
    };
    desktopRuntimeMocks.runtime = null;
    dictionaryApiMocks.listSources.mockReset();
    dictionaryApiMocks.lookupSources.mockReset();
    localLearningEventMocks.recordDesktopLocalLookupEvent.mockReset();
  });

  it("injects enabled dictionary sources from web settings", () => {
    render(<Harness options={{ logLookups: false }} />);

    expect(sharedMocks.useWordExplainer).toHaveBeenCalledWith(
      expect.objectContaining({
        logLookups: false,
        dictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
      }),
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

  it("injects desktop local dictionary client and disables remote lookup logging in Local-Only mode", async () => {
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
    localLearningEventMocks.recordDesktopLocalLookupEvent.mockResolvedValue(
      true,
    );

    render(<Harness />);

    const call = (
      sharedMocks.useWordExplainer as unknown as {
        mock: { calls: Array<[unknown]> };
      }
    ).mock.calls.at(-1)?.[0];
    expect(call).toBeTruthy();
    const passedOptions = call as NonNullable<typeof call> & {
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
    };
    expect(passedOptions).toEqual(
      expect.objectContaining({
        logLookups: false,
        dictionarySourceIds: ["free_ecdict", "free_wiktextract_en"],
        dictionaryLookupClient: expect.any(Object),
        onLookupLogged: expect.any(Function),
      }),
    );

    await expect(
      passedOptions.dictionaryLookupClient.listSources(),
    ).resolves.toEqual({
      items: [
        expect.objectContaining({
          source_id: "local_demo",
        }),
      ],
    });
    await expect(
      passedOptions.dictionaryLookupClient.lookupSources("offline", [
        "local_demo",
      ]),
    ).resolves.toEqual({
      word: "offline",
      found: true,
      results: [],
    });

    passedOptions.onLookupLogged({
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
  });
});
