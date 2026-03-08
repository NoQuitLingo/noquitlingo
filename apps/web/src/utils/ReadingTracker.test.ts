import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import ReadingTracker from "./ReadingTracker";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("ReadingTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    const listeners = new Map<string, Set<EventListener>>();
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        hidden: false,
        addEventListener: (event: string, handler: EventListener) => {
          if (!listeners.has(event)) {
            listeners.set(event, new Set());
          }
          listeners.get(event)?.add(handler);
        },
        removeEventListener: (event: string, handler: EventListener) => {
          listeners.get(event)?.delete(handler);
        },
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("does not start heartbeat if tracker ended before start resolves", async () => {
    const startDeferred = deferred<{ success: boolean; session_id: number }>();
    const api = {
      post: vi.fn((path: string) => {
        if (path === "/api/reading/start") {
          return startDeferred.promise;
        }
        return Promise.resolve({ success: true });
      }),
      put: vi.fn(() => Promise.resolve({ success: true })),
    };

    const tracker = new ReadingTracker(
      {
        id: "epub:test:0",
        source_type: "epub",
        title: "Test",
        sentences: ["one", "two"],
      },
      api,
    );

    const startPromise = tracker.start();
    await tracker.end();

    startDeferred.resolve({ success: true, session_id: 42 });
    await startPromise;

    await vi.advanceTimersByTimeAsync(30_000);
    expect(api.put).not.toHaveBeenCalled();
  });
});
