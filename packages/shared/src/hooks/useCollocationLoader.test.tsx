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

vi.mock("@noquitlingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/api")>()),
  sentenceStudyApi: {
    detectCollocationsBatch: apiMocks.detectCollocationsBatch,
    prefetchCollocations: apiMocks.prefetchCollocations,
  },
}));

import {
  useCollocationLoader,
  type InitialCollocationEntry,
  type UseCollocationLoaderReturn,
} from "./useCollocationLoader";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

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
  enabled = true,
  prefetchAhead = 5,
  foregroundDemandPolicy,
  publishCacheVersion,
  initialEntries,
  cacheScopeKey,
  publishDiagnostics,
}: {
  onValue: (value: UseCollocationLoaderReturn) => void;
  enabled?: boolean;
  prefetchAhead?: number;
  foregroundDemandPolicy?: "replace" | "serialize";
  publishCacheVersion?: boolean;
  initialEntries?: readonly InitialCollocationEntry[];
  cacheScopeKey?: string;
  publishDiagnostics?: boolean;
}) {
  const value = useCollocationLoader({
    enabled,
    prefetchAhead,
    foregroundDemandPolicy,
    publishCacheVersion,
    initialEntries,
    cacheScopeKey,
    publishDiagnostics,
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

  it("synchronously seeds cached and cached-empty entries when a scope appears", async () => {
    let loader!: UseCollocationLoaderReturn;
    const cachedSentence = "They carry out the plan.";
    const emptySentence = "Nothing special happens here.";
    let renderer!: ReturnType<typeof create>;

    act(() => {
      renderer = create(
        <HookHarness cacheScopeKey="" onValue={(value) => (loader = value)} />,
      );
    });
    expect(loader.isLoaded(cachedSentence)).toBe(false);

    act(() => {
      renderer.update(
        <HookHarness
          cacheScopeKey="epub:book:1:bootstrap"
          initialEntries={[
            {
              sentence: cachedSentence,
              collocations: [
                {
                  text: "carry out",
                  start_word_idx: 1,
                  end_word_idx: 2,
                },
              ],
            },
            { sentence: emptySentence, collocations: [] },
          ]}
          onValue={(value) => (loader = value)}
        />,
      );
    });

    expect(loader.collocationStore.getCollocations(cachedSentence)).toEqual([
      {
        text: "carry out",
        start_word_idx: 1,
        end_word_idx: 2,
      },
    ]);
    expect(loader.collocationStore.getCollocations(emptySentence)).toEqual([]);
    expect(loader.diagnostics.initialEntryCount).toBe(2);

    await act(async () => {
      await loader.loadCollocations([cachedSentence, emptySentence]);
    });
    expect(apiMocks.detectCollocationsBatch).not.toHaveBeenCalled();
  });

  it("publishes late live-state phrases into the mounted reader without replacing foreground results", async () => {
    let loader!: UseCollocationLoaderReturn;
    const foreground = "They set off yesterday.";
    const next = "We set off early.";
    const empty = "Nothing special here.";
    const phrase = { text: "set off", start_word_idx: 1, end_word_idx: 2 };
    const reader = (initialEntries: InitialCollocationEntry[]) => (
      <HookHarness
        cacheScopeKey="chapter"
        publishCacheVersion={false}
        initialEntries={initialEntries}
        onValue={(value) => (loader = value)}
      />
    );
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(reader([]));
    });
    const store = loader.collocationStore;
    const onChange = vi.fn();
    store.subscribeSentences([next, empty], onChange);
    apiMocks.detectCollocationsBatch.mockResolvedValueOnce({
      results: { [foreground]: [] },
    });
    await act(() => loader.loadCollocations([foreground]));

    // The bootstrap lands while a two-chunk load is still on its first request.
    const first = Array.from({ length: 10 }, (_, i) => `Sentence ${i}.`);
    const pending = deferred<{ results: Record<string, never[]> }>();
    apiMocks.detectCollocationsBatch.mockReturnValueOnce(pending.promise);
    let load!: Promise<void>;
    act(() => {
      load = loader.loadCollocations([...first, next, empty]);
    });
    const entries = [
      { sentence: foreground, collocations: [phrase] },
      { sentence: next, collocations: [phrase] },
      { sentence: empty, collocations: [] },
    ];
    act(() => renderer.update(reader(entries)));
    act(() => renderer.update(reader([...entries])));
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(store.getCollocations(foreground)).toEqual([]);
    expect(store.getCollocations(next)).toEqual([phrase]);
    expect(store.getCollocations(empty)).toEqual([]);
    await act(async () => {
      pending.resolve({
        results: Object.fromEntries(first.map((s) => [s, []])),
      });
      await load;
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(2);
  });

  it("clears seeded and asynchronously loaded data when the cache scope changes", async () => {
    let loader!: UseCollocationLoaderReturn;
    const oldSentence = "Old source sentence.";
    let renderer!: ReturnType<typeof create>;

    act(() => {
      renderer = create(
        <HookHarness
          cacheScopeKey="source-a"
          initialEntries={[{ sentence: oldSentence, collocations: [] }]}
          onValue={(value) => (loader = value)}
        />,
      );
    });
    expect(loader.isLoaded(oldSentence)).toBe(true);

    act(() => {
      renderer.update(
        <HookHarness
          cacheScopeKey="source-b"
          initialEntries={[]}
          onValue={(value) => (loader = value)}
        />,
      );
    });

    expect(loader.isLoaded(oldSentence)).toBe(false);
    expect(loader.diagnostics.initialEntryCount).toBe(0);
  });

  it("does not coalesce a new scope onto a stale same-sentence request", async () => {
    let loader!: UseCollocationLoaderReturn;
    const sentence = "The same sentence appears in both sources.";
    const oldRequest = deferred<{ results: Record<string, unknown[]> }>();
    const newRequest = deferred<{ results: Record<string, unknown[]> }>();
    apiMocks.detectCollocationsBatch
      .mockReturnValueOnce(oldRequest.promise)
      .mockReturnValueOnce(newRequest.promise);
    let renderer!: ReturnType<typeof create>;
    let oldLoad!: Promise<void>;

    act(() => {
      renderer = create(
        <HookHarness
          cacheScopeKey="source-a"
          onValue={(value) => (loader = value)}
        />,
      );
    });
    act(() => {
      oldLoad = loader.loadCollocations([sentence]);
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(1);

    act(() => {
      renderer.update(
        <HookHarness
          cacheScopeKey="source-b"
          onValue={(value) => (loader = value)}
        />,
      );
    });
    const newLoad = loader.loadCollocations([sentence]);
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(2);

    await act(async () => {
      oldRequest.resolve({
        results: {
          [sentence]: [
            { text: "old phrase", start_word_idx: 0, end_word_idx: 1 },
          ],
        },
      });
      newRequest.resolve({
        results: {
          [sentence]: [
            { text: "new phrase", start_word_idx: 1, end_word_idx: 2 },
          ],
        },
      });
      await Promise.all([oldLoad, newLoad]);
    });

    expect(loader.collocationStore.getCollocations(sentence)).toEqual([
      { text: "new phrase", start_word_idx: 1, end_word_idx: 2 },
    ]);
  });

  it("resets published loading state when the owner scope changes", async () => {
    let loader!: UseCollocationLoaderReturn;
    const request = deferred<{ results: Record<string, unknown[]> }>();
    apiMocks.detectCollocationsBatch.mockReturnValueOnce(request.promise);
    let renderer!: ReturnType<typeof create>;
    let load!: Promise<void>;

    act(() => {
      renderer = create(
        <HookHarness
          cacheScopeKey="source-a"
          onValue={(value) => (loader = value)}
        />,
      );
    });
    act(() => {
      load = loader.loadCollocations(["A pending sentence."]);
    });
    expect(loader.isLoading).toBe(true);

    act(() => {
      renderer.update(
        <HookHarness
          cacheScopeKey="source-b"
          onValue={(value) => (loader = value)}
        />,
      );
    });
    expect(loader.isLoading).toBe(false);

    await act(async () => {
      request.resolve({ results: {} });
      await load;
    });
    expect(loader.isLoading).toBe(false);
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

  it("resumes deferred prefetch after foreground settles without another caller event", async () => {
    vi.useFakeTimers();
    let loader!: UseCollocationLoaderReturn;
    const request = deferred<{ results: Record<string, never[]> }>();
    apiMocks.detectCollocationsBatch.mockReturnValue(request.promise);
    apiMocks.prefetchCollocations.mockResolvedValue({ count: 1 });
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(<HookHarness onValue={(value) => (loader = value)} />);
    });
    let load!: Promise<void>;
    act(() => {
      load = loader.loadCollocations(["Visible sentence."]);
      loader.prefetchCollocations(["Visible sentence.", "Upcoming sentence."]);
      vi.advanceTimersByTime(250);
    });
    expect(apiMocks.prefetchCollocations).not.toHaveBeenCalled();
    await act(async () => {
      request.resolve({ results: { "Visible sentence.": [] } });
      await load;
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(apiMocks.prefetchCollocations).toHaveBeenCalledExactlyOnceWith(
      ["Upcoming sentence."],
      expect.objectContaining({ signal: expect.any(Object) }),
    );
    act(() => renderer.unmount());
  });

  it("retains only the latest prefetch window and lets queued foreground work finish first", async () => {
    vi.useFakeTimers();
    let loader!: UseCollocationLoaderReturn;
    const first = deferred<{ results: Record<string, never[]> }>();
    const second = deferred<{ results: Record<string, never[]> }>();
    apiMocks.detectCollocationsBatch
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    apiMocks.prefetchCollocations.mockResolvedValue({ count: 1 });
    let renderer!: ReturnType<typeof create>;
    act(() => {
      renderer = create(
        <HookHarness
          foregroundDemandPolicy="serialize"
          onValue={(value) => (loader = value)}
        />,
      );
    });
    let firstLoad!: Promise<void>;
    let secondLoad!: Promise<void>;
    act(() => {
      firstLoad = loader.loadCollocations(["First visible."]);
      loader.prefetchCollocations(["Stale upcoming."]);
      vi.advanceTimersByTime(250);
      secondLoad = loader.loadCollocations(["Next visible."]);
      loader.prefetchCollocations(["Next visible.", "Latest upcoming."]);
      vi.advanceTimersByTime(250);
    });
    await act(async () => {
      first.resolve({ results: { "First visible.": [] } });
      await firstLoad;
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(2);
    expect(apiMocks.prefetchCollocations).not.toHaveBeenCalled();
    await act(async () => {
      second.resolve({ results: { "Next visible.": [] } });
      await secondLoad;
      await vi.advanceTimersByTimeAsync(250);
    });
    expect(apiMocks.prefetchCollocations).toHaveBeenCalledExactlyOnceWith(
      ["Latest upcoming."],
      expect.objectContaining({ signal: expect.any(Object) }),
    );
    act(() => renderer.unmount());
  });

  it.each(["scope", "disable", "unmount"] as const)(
    "discards deferred prefetch on %s cleanup",
    async (cleanup) => {
      vi.useFakeTimers();
      let loader!: UseCollocationLoaderReturn;
      const request = deferred<{ results: Record<string, never[]> }>();
      apiMocks.detectCollocationsBatch.mockReturnValue(request.promise);
      apiMocks.prefetchCollocations.mockResolvedValue({ count: 1 });
      let renderer!: ReturnType<typeof create>;
      const onValue = (value: UseCollocationLoaderReturn) => (loader = value);
      act(() => {
        renderer = create(
          <HookHarness cacheScopeKey="source-a" onValue={onValue} />,
        );
      });
      let load!: Promise<void>;
      act(() => {
        load = loader.loadCollocations(["Visible sentence."]);
        loader.prefetchCollocations(["Old upcoming."]);
        vi.advanceTimersByTime(250);
      });
      act(() => {
        if (cleanup === "unmount") renderer.unmount();
        else
          renderer.update(
            <HookHarness
              cacheScopeKey={cleanup === "scope" ? "source-b" : "source-a"}
              enabled={cleanup !== "disable"}
              onValue={onValue}
            />,
          );
      });
      if (cleanup === "disable") {
        // Re-enabling before the old provider promise resolves must not resurrect demand.
        act(() =>
          renderer.update(
            <HookHarness cacheScopeKey="source-a" onValue={onValue} />,
          ),
        );
      }
      await act(async () => {
        request.resolve({ results: {} });
        await load;
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(apiMocks.prefetchCollocations).not.toHaveBeenCalled();
      if (cleanup !== "unmount") act(() => renderer.unmount());
    },
  );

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

  it("publishes Preview diagnostics for actual requests and cache waves", async () => {
    let loader!: UseCollocationLoaderReturn;
    const sentence = "They carry out the diagnostic plan.";
    apiMocks.detectCollocationsBatch.mockResolvedValue({
      results: { [sentence]: [] },
    });

    act(() => {
      create(
        <HookHarness
          cacheScopeKey="diagnostic-source"
          publishDiagnostics
          onValue={(value) => (loader = value)}
        />,
      );
    });

    await act(async () => {
      await loader.loadCollocations([sentence]);
    });

    expect(loader.diagnostics).toEqual({
      initialEntryCount: 0,
      foregroundRequestCount: 1,
      publishWaveCount: 1,
    });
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

  it("serializes shifted foreground windows and only requests the uncached remainder", async () => {
    let loader!: UseCollocationLoaderReturn;
    let firstSignal!: AbortSignal;
    const firstSentence = "The first window starts here.";
    const overlappingSentence = "Both windows contain this sentence.";
    const shiftedSentence = "The shifted window adds this sentence.";
    const firstRequest = deferred<{ results: Record<string, unknown[]> }>();

    apiMocks.detectCollocationsBatch.mockImplementation(
      (sentences: string[], options: { signal: AbortSignal }) => {
        if (sentences.includes(firstSentence)) {
          firstSignal = options.signal;
          return firstRequest.promise;
        }
        return Promise.resolve({
          results: Object.fromEntries(
            sentences.map((sentence) => [sentence, []]),
          ),
        });
      },
    );

    act(() => {
      create(
        <HookHarness
          foregroundDemandPolicy="serialize"
          onValue={(value) => (loader = value)}
        />,
      );
    });

    let firstLoad!: Promise<void>;
    let shiftedLoad!: Promise<void>;
    act(() => {
      firstLoad = loader.loadCollocations([firstSentence, overlappingSentence]);
      shiftedLoad = loader.loadCollocations([
        overlappingSentence,
        shiftedSentence,
      ]);
    });

    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(1);
    expect(firstSignal.aborted).toBe(false);

    firstRequest.resolve({
      results: {
        [firstSentence]: [],
        [overlappingSentence]: [],
      },
    });
    await act(async () => {
      await Promise.all([firstLoad, shiftedLoad]);
    });

    expect(firstSignal.aborted).toBe(false);
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(2);
    expect(apiMocks.detectCollocationsBatch.mock.calls[1][0]).toEqual([
      shiftedSentence,
    ]);
    expect(loader.isLoaded(firstSentence)).toBe(true);
    expect(loader.isLoaded(overlappingSentence)).toBe(true);
    expect(loader.isLoaded(shiftedSentence)).toBe(true);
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

  it("caches only explicit partial results and continues with later chunks", async () => {
    const now = vi.spyOn(Date, "now").mockReturnValue(1_000);
    let loader!: UseCollocationLoaderReturn;
    const sentences = Array.from(
      { length: 11 },
      (_, index) => `Partial response sentence ${index}.`,
    );
    const failedSentence = sentences[4];
    apiMocks.detectCollocationsBatch
      .mockResolvedValueOnce({
        results: Object.fromEntries(
          sentences
            .slice(0, 10)
            .filter((sentence) => sentence !== failedSentence)
            .map((sentence) => [sentence, []]),
        ),
        failures: {
          [failedSentence]: {
            code: "COLLOCATION_PROVIDER_OUTPUT_INVALID",
            retryable: true,
            retry_after_seconds: 5,
          },
        },
      })
      .mockResolvedValueOnce({
        results: { [sentences[10]]: [] },
        failures: {},
      })
      .mockResolvedValueOnce({
        results: { [failedSentence]: [] },
        failures: {},
      });

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });

    await act(async () => {
      await loader.loadCollocations(sentences);
    });

    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(2);
    expect(loader.isLoaded(sentences[0])).toBe(true);
    expect(loader.isLoaded(failedSentence)).toBe(false);
    expect(loader.getCollocations(failedSentence)).toBeUndefined();
    expect(loader.isLoaded(sentences[10])).toBe(true);

    await act(async () => {
      await loader.loadCollocations([failedSentence]);
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(2);

    now.mockReturnValue(6_001);
    await act(async () => {
      await loader.loadCollocations([failedSentence]);
    });
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(3);
    expect(loader.isLoaded(failedSentence)).toBe(true);
    now.mockRestore();
  });

  it("isolates a legacy 503 sentence and continues with later chunks", async () => {
    let loader!: UseCollocationLoaderReturn;
    const sentences = Array.from(
      { length: 11 },
      (_, index) => `Legacy batch sentence ${index}.`,
    );
    const failedSentence = sentences[4];
    const providerOutputError = Object.assign(new Error("invalid output"), {
      status: 503,
    });
    apiMocks.detectCollocationsBatch.mockImplementation(
      async (chunk: string[]) => {
        if (chunk.includes(failedSentence)) {
          throw providerOutputError;
        }
        return {
          results: Object.fromEntries(chunk.map((sentence) => [sentence, []])),
        };
      },
    );

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });

    await act(async () => {
      await loader.loadCollocations(sentences);
    });

    expect(apiMocks.detectCollocationsBatch.mock.calls.length).toBeGreaterThan(
      2,
    );
    sentences
      .filter((sentence) => sentence !== failedSentence)
      .forEach((sentence) => expect(loader.isLoaded(sentence)).toBe(true));
    expect(loader.isLoaded(failedSentence)).toBe(false);
    expect(loader.getCollocations(failedSentence)).toBeUndefined();
  });

  it("bounds legacy 503 split attempts across the whole foreground load", async () => {
    let loader!: UseCollocationLoaderReturn;
    const sentences = Array.from(
      { length: 21 },
      (_, index) => `Unavailable provider sentence ${index}.`,
    );
    apiMocks.detectCollocationsBatch.mockRejectedValue(
      Object.assign(new Error("provider unavailable"), { status: 503 }),
    );

    act(() => {
      create(<HookHarness onValue={(value) => (loader = value)} />);
    });

    await act(async () => {
      await loader.loadCollocations(sentences);
    });

    // Three root chunks still run; recursive compatibility probes share eight
    // additional calls instead of multiplying the outage per chunk.
    expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(11);
    sentences.forEach((sentence) =>
      expect(loader.isLoaded(sentence)).toBe(false),
    );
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

  it.each([
    [429, "usage.quota_exhausted"],
    [503, "usage.temporarily_unavailable"],
  ])(
    "keeps usage rejection %s terminal across later viewport and prefetch demand until the source changes",
    async (status, code) => {
      vi.useFakeTimers();
      let loader!: UseCollocationLoaderReturn;
      apiMocks.detectCollocationsBatch.mockRejectedValue(
        Object.assign(new Error("AI unavailable"), { status, code }),
      );
      let renderer!: ReturnType<typeof create>;
      act(() => {
        renderer = create(
          <HookHarness
            cacheScopeKey="source-A"
            onValue={(value) => (loader = value)}
          />,
        );
      });
      act(() => {
        loader.prefetchCollocations(["Queued prefetch."]);
      });
      await act(async () => {
        await loader.loadCollocations([
          "A quota-rejected sentence.",
          "A later sentence.",
        ]);
      });
      expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(1);
      expect(loader.isLoaded("A quota-rejected sentence.")).toBe(false);
      await act(async () => {
        await loader.loadCollocations(["New viewport."]);
        loader.prefetchCollocations(["New prefetch."]);
        await vi.advanceTimersByTimeAsync(1000);
      });
      expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(1);
      expect(apiMocks.prefetchCollocations).not.toHaveBeenCalled();
      await act(async () => {
        renderer.update(
          <HookHarness
            cacheScopeKey="source-B"
            onValue={(value) => (loader = value)}
          />,
        );
      });
      await act(async () => {
        await loader.loadCollocations(["A new source."]);
      });
      expect(apiMocks.detectCollocationsBatch).toHaveBeenCalledTimes(2);
    },
  );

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
