import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
vi.mock("./analyticsTracker", () => ({
  trackEvent: vi.fn(),
}));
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
      put: vi.fn((_path: string, _payload: Record<string, unknown>) =>
        Promise.resolve({ success: true }),
      ),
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

  it("resumes active time counting after idle when user interacts again", async () => {
    const api = {
      post: vi.fn((path: string) => {
        if (path === "/api/reading/start") {
          return Promise.resolve({ success: true, session_id: 7 });
        }
        return Promise.resolve({ success: true });
      }),
      put: vi.fn((_path: string, _payload: Record<string, unknown>) =>
        Promise.resolve({ success: true }),
      ),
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

    await tracker.start();

    // Let tracker enter idle state.
    await vi.advanceTimersByTimeAsync(31_000);
    const beforeResume = Number(
      (
        api.put.mock.calls.at(-1)?.[1] as
          | { total_active_seconds?: number }
          | undefined
      )?.total_active_seconds ?? 0,
    );

    // User reads again (sentence visibility update).
    tracker.onSentenceView(1);

    // Next heartbeat should continue increasing active time.
    await vi.advanceTimersByTimeAsync(10_000);
    const afterResume = Number(
      (
        api.put.mock.calls.at(-1)?.[1] as
          | { total_active_seconds?: number }
          | undefined
      )?.total_active_seconds ?? 0,
    );

    expect(afterResume).toBeGreaterThan(beforeResume);
  });
});
