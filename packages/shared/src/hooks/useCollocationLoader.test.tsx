import React from "react";
import { act, create } from "react-test-renderer";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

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

import {
  useCollocationLoader,
  type UseCollocationLoaderReturn,
} from "./useCollocationLoader";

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
}

describe("useCollocationLoader", () => {
  beforeEach(() => {
    apiMocks.detectCollocationsBatch.mockReset();
    apiMocks.prefetchCollocations.mockReset();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("makes prefetch yield while a foreground load is active", () => {
    vi.useFakeTimers();
    let loader!: UseCollocationLoaderReturn;
    apiMocks.detectCollocationsBatch.mockReturnValue(new Promise(() => {}));
    apiMocks.prefetchCollocations.mockResolvedValue(undefined);

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });

    act(() => {
      void loader.loadCollocations([
        "First pending sentence.",
        "Second pending sentence.",
      ]);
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

    expect(apiMocks.prefetchCollocations).not.toHaveBeenCalled();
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
    expect(apiMocks.prefetchCollocations).toHaveBeenCalledWith(
      [
        "Latest sentence 1.",
        "Latest sentence 2.",
        "Latest sentence 3.",
        "Latest sentence 4.",
        "Latest sentence 5.",
      ],
      expect.objectContaining({ signal: expect.any(Object) }),
    );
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

  it("coalesces duplicate foreground demand into one request", async () => {
    let loader!: UseCollocationLoaderReturn;
    const sentence = "They take off at noon.";
    const request = deferred<{ results: Record<string, unknown[]> }>();
    apiMocks.detectCollocationsBatch.mockReturnValue(request.promise);

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });

    let first!: Promise<void>;
    let second!: Promise<void>;
    act(() => {
      first = loader.loadCollocations([sentence]);
      second = loader.loadCollocations([sentence]);
    });

    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(1);
    request.resolve({ results: { [sentence]: [] } });
    await act(async () => {
      await Promise.all([first, second]);
    });
    expect(loader.isLoaded(sentence)).toBe(true);
  });

  it("aborts stale foreground demand when a newer window arrives", async () => {
    let loader!: UseCollocationLoaderReturn;
    let staleSignal!: AbortSignal;
    const staleSentence = "Stale playback sentence.";
    const latestSentence = "Latest playback sentence.";

    apiMocks.detectCollocationsBatch.mockImplementation(
      (sentences: string[], options: { signal: AbortSignal }) => {
        if (sentences[0] === staleSentence) {
          staleSignal = options.signal;
          return new Promise((_resolve, reject) => {
            options.signal.addEventListener("abort", () => {
              const error = new Error("aborted");
              error.name = "AbortError";
              reject(error);
            });
          });
        }
        return Promise.resolve({ results: { [latestSentence]: [] } });
      },
    );

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });

    let staleLoad!: Promise<void>;
    act(() => {
      staleLoad = loader.loadCollocations([staleSentence]);
    });
    await act(async () => {
      await loader.loadCollocations([latestSentence]);
      await staleLoad;
    });

    expect(staleSignal.aborted).toBe(true);
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(2);
    expect(loader.isLoaded(staleSentence)).toBe(false);
    expect(loader.isLoaded(latestSentence)).toBe(true);
  });

  it("runs at most one foreground batch and caps each request at ten", async () => {
    let loader!: UseCollocationLoaderReturn;
    const sentences = Array.from(
      { length: 21 },
      (_, index) => `Bounded sentence ${index}.`,
    );
    const first = deferred<{ results: Record<string, unknown[]> }>();
    const second = deferred<{ results: Record<string, unknown[]> }>();
    const third = deferred<{ results: Record<string, unknown[]> }>();
    apiMocks.detectCollocationsBatch
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });

    let load!: Promise<void>;
    act(() => {
      load = loader.loadCollocations(sentences);
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(1);
    expect(apiMocks.detectCollocationsBatch.mock.calls[0][0]).toHaveLength(10);

    await act(async () => {
      first.resolve({ results: {} });
      await Promise.resolve();
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(2);
    expect(apiMocks.detectCollocationsBatch.mock.calls[1][0]).toHaveLength(10);

    await act(async () => {
      second.resolve({ results: {} });
      await Promise.resolve();
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(3);
    expect(apiMocks.detectCollocationsBatch.mock.calls[2][0]).toHaveLength(1);

    third.resolve({ results: {} });
    await act(async () => {
      await load;
    });
  });

  it("retries 429 responses only within the bounded Retry-After policy", async () => {
    vi.useFakeTimers();
    const randomSpy = vi.spyOn(Math, "random").mockReturnValue(0.5);
    let loader!: UseCollocationLoaderReturn;
    const sentence = "Retry this collocation sentence.";
    const overload = Object.assign(new Error("busy"), {
      status: 429,
      response: new Response(null, { headers: { "Retry-After": "0.1" } }),
    });
    apiMocks.detectCollocationsBatch
      .mockRejectedValueOnce(overload)
      .mockRejectedValueOnce(overload)
      .mockResolvedValueOnce({ results: { [sentence]: [] } });

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });
    let load!: Promise<void>;
    act(() => {
      load = loader.loadCollocations([sentence]);
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(2);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
      await load;
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(3);
    expect(loader.isLoaded(sentence)).toBe(true);
    randomSpy.mockRestore();
  });

  it("aborts foreground transport when the hook unmounts", () => {
    let loader!: UseCollocationLoaderReturn;
    let signal!: AbortSignal;
    apiMocks.detectCollocationsBatch.mockImplementation(
      (_sentences: string[], options: { signal: AbortSignal }) => {
        signal = options.signal;
        return new Promise(() => {});
      },
    );

    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(<HookHarness onValue={(value) => (loader = value)} />);
    });
    act(() => {
      void loader.loadCollocations(["Unmounted sentence."]);
    });
    expect(signal.aborted).toBe(false);

    act(() => {
      renderer.unmount();
    });
    expect(signal.aborted).toBe(true);
  });
});
