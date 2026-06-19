import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  prefetchAhead = 5,
  publishCacheVersion,
}: {
  onValue: (value: UseCollocationLoaderReturn) => void;
  prefetchAhead?: number;
  publishCacheVersion?: boolean;
}) {
  const value = useCollocationLoader({
    enabled: true,
    prefetchAhead,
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

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does not prefetch sentences already pending in a foreground load", () => {
    vi.useFakeTimers();
    let loader!: UseCollocationLoaderReturn;
    apiMocks.detectCollocationsBatch.mockReturnValue(new Promise(() => {}));
    apiMocks.prefetchCollocations.mockResolvedValue(undefined);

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

    expect(apiMocks.prefetchCollocations).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(apiMocks.prefetchCollocations).toHaveBeenCalledTimes(1);
    expect(apiMocks.prefetchCollocations).toHaveBeenCalledWith([
      "Fresh upcoming sentence.",
    ]);
  });

  it("debounces prefetch calls so the latest window wins and caps the batch at five", () => {
    vi.useFakeTimers();
    let loader!: UseCollocationLoaderReturn;
    apiMocks.prefetchCollocations.mockResolvedValue(undefined);

    act(() => {
      create(
        <HookHarness
          prefetchAhead={10}
          onValue={(value) => (loader = value)}
        />,
      );
    });

    act(() => {
      loader.prefetchCollocations([
        "Stale sentence 1.",
        "Stale sentence 2.",
        "Stale sentence 3.",
      ]);
      vi.advanceTimersByTime(249);
      loader.prefetchCollocations([
        "Latest sentence 1.",
        "Latest sentence 2.",
        "Latest sentence 3.",
        "Latest sentence 4.",
        "Latest sentence 5.",
        "Latest sentence 6.",
      ]);
    });

    expect(apiMocks.prefetchCollocations).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(250);
    });

    expect(apiMocks.prefetchCollocations).toHaveBeenCalledTimes(1);
    expect(apiMocks.prefetchCollocations).toHaveBeenCalledWith([
      "Latest sentence 1.",
      "Latest sentence 2.",
      "Latest sentence 3.",
      "Latest sentence 4.",
      "Latest sentence 5.",
    ]);
  });

  it("attaches a rejection handler to fire-and-forget prefetch requests", () => {
    vi.useFakeTimers();
    let loader!: UseCollocationLoaderReturn;
    const catchSpy = vi.fn();
    apiMocks.prefetchCollocations.mockReturnValue({ catch: catchSpy });

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });

    act(() => {
      loader.prefetchCollocations(["Upcoming sentence."]);
      vi.advanceTimersByTime(250);
    });

    expect(apiMocks.prefetchCollocations).toHaveBeenCalledTimes(1);
    expect(catchSpy).toHaveBeenCalledTimes(1);
    expect(catchSpy.mock.calls[0][0]).toEqual(expect.any(Function));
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
