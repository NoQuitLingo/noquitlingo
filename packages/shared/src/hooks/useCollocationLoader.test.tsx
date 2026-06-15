import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({
  detectCollocationsBatch: vi.fn(),
  prefetchCollocations: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  sentenceStudyApi: {
    detectCollocationsBatch: apiMocks.detectCollocationsBatch,
    prefetchCollocations: apiMocks.prefetchCollocations,
  },
}));

import { useCollocationLoader, type UseCollocationLoaderReturn } from "./useCollocationLoader";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }

    originalConsoleError(...args);
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

function HookHarness({
  onValue,
  publishCacheVersion,
}: {
  onValue: (value: UseCollocationLoaderReturn) => void;
  publishCacheVersion?: boolean;
}) {
  const value = useCollocationLoader({
    enabled: true,
    prefetchAhead: 5,
    publishCacheVersion,
  });
  onValue(value);
  return null;
}

describe("useCollocationLoader", () => {
  beforeEach(() => {
    apiMocks.detectCollocationsBatch.mockReset();
    apiMocks.prefetchCollocations.mockReset();
  });

  it("does not prefetch sentences already pending in a foreground load", () => {
    let loader!: UseCollocationLoaderReturn;
    apiMocks.detectCollocationsBatch.mockReturnValue(new Promise(() => {}));

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });

    act(() => {
      void loader.loadCollocations(["First pending sentence.", "Second pending sentence."]);
      loader.prefetchCollocations([
        "First pending sentence.",
        "Second pending sentence.",
        "Fresh upcoming sentence.",
      ]);
    });

    expect(apiMocks.prefetchCollocations).toHaveBeenCalledTimes(1);
    expect(apiMocks.prefetchCollocations).toHaveBeenCalledWith([
      "Fresh upcoming sentence.",
    ]);
  });

  it("can publish sentence store updates without bumping the hook cache version", async () => {
    let loader!: UseCollocationLoaderReturn;
    const sentence = "This sentence has a useful collocation.";
    const listener = vi.fn();
    apiMocks.detectCollocationsBatch.mockResolvedValue({
      results: {
        [sentence]: [
          {
            text: "useful collocation",
            start_word_idx: 4,
            end_word_idx: 5,
          },
        ],
      },
    });

    act(() => {
      create(
        <HookHarness
          publishCacheVersion={false}
          onValue={(value) => (loader = value)}
        />,
      );
    });

    const initialCacheVersion = loader.cacheVersion;
    const unsubscribe = loader.collocationStore.subscribeSentences(
      [sentence],
      listener,
    );

    await act(async () => {
      await loader.loadCollocations([sentence]);
    });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(loader.collocationStore.getCollocations(sentence)).toEqual([
      {
        text: "useful collocation",
        start_word_idx: 4,
        end_word_idx: 5,
      },
    ]);
    expect(loader.cacheVersion).toBe(initialCacheVersion);

    unsubscribe();
  });
});
