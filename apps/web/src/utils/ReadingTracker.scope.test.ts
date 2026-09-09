import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createReadingProgressBinding,
  writeReadingProgressOutbox,
  prepareReadingProgressReplay,
  subscribeContentProgressChanged,
} from "@lumoralingo/shared";
import { createCacheScope } from "@lumoralingo/shared/client-cache";
import ReadingTracker from "./ReadingTracker";
import { getWebReadingProgressStorage } from "./webReadingProgressStorage";

vi.mock("./analyticsTracker", () => ({ trackEvent: vi.fn() }));
vi.mock("./actionFailureReporting", () => ({
  reportWebActionFailure: vi.fn(),
}));
const id = "epub:book:1";
let generation = 0;
const bind = (account = "a") => {
  const owner = ++generation;
  return createReadingProgressBinding(
    createCacheScope("https://reader.test", account),
    () => owner === generation,
  );
};
const data = new Map<string, string>();
const storage = {
  get length() {
    return data.size;
  },
  key: (index: number) => [...data.keys()][index] ?? null,
  getItem: vi.fn((key: string) => data.get(key) ?? null),
  setItem: vi.fn((key: string, value: string) => {
    data.set(key, value);
  }),
  removeItem: vi.fn((key: string) => {
    data.delete(key);
  }),
};
let trackers: ReadingTracker[] = [];
const api = { put: vi.fn(), post: vi.fn() };
const create = (binding: ReturnType<typeof bind>, denied = vi.fn()) => {
  const tracker = new ReadingTracker(
    { id, source_type: "epub", title: "Book" },
    api,
    binding,
    denied,
  );
  trackers.push(tracker);
  return tracker;
};
const pending = (binding: ReturnType<typeof bind>) => {
  const value = data.get(binding.pendingKey("epub", id));
  return value ? JSON.parse(value) : null;
};
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  data.clear();
  trackers = [];
  vi.stubGlobal("window", { localStorage: storage });
  vi.stubGlobal("document", {
    hidden: false,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  api.put.mockReset().mockResolvedValue({
    source_type: "epub",
    source_id: id,
    is_completed: false,
  });
  api.post.mockReset().mockResolvedValue({ status: "ok" });
});
afterEach(async () => {
  generation++;
  for (const tracker of trackers) await tracker.end();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("Web account-bound Reading tracker", () => {
  it("rejects an unbound JavaScript caller before starting any work", () => {
    expect(
      () =>
        new ReadingTracker(
          { id },
          api,
          undefined as unknown as ReturnType<typeof bind>,
        ),
    ).toThrow("requires an account binding");
    expect(api.put).not.toHaveBeenCalled();
    expect(api.post).not.toHaveBeenCalled();
    expect(data.size).toBe(0);
  });
  it("does not bypass a durable replay basis through startup's ordinary PUT", async () => {
    const binding = bind();
    const adapter = getWebReadingProgressStorage();
    const receipt = await writeReadingProgressOutbox(adapter, binding, {
      source_type: "epub",
      source_id: id,
      anchor: { kind: "sentence", index: 7 },
    });
    await prepareReadingProgressReplay(
      adapter,
      binding,
      receipt,
      {
        requested_source_id: id,
        source_type: "epub",
        source_id: id,
        anchor: { kind: "sentence", index: 7 },
        total: 100,
        content_version: "a".repeat(64),
        progress_version: "b".repeat(64),
        progress: {
          source_type: "epub",
          source_id: id,
          anchor: null,
          is_completed: false,
        },
      },
      new AbortController().signal,
    );
    await create(binding).start();
    expect(api.put).not.toHaveBeenCalled();
    expect(pending(binding)?.replay_basis.progress_version).toBe(
      "b".repeat(64),
    );
  });
  it("retains mismatched canonical acknowledgements without switching the current unit", async () => {
    const binding = bind(),
      tracker = create(binding);
    await tracker.start();
    api.put.mockResolvedValueOnce({
      source_type: "epub",
      source_id: "epub:other:1",
    });
    tracker.onSentenceView(6);
    await tracker.flushProgress();
    expect(tracker.getCurrentSourceId()).toBe(id);
    expect(pending(binding)?.anchor.index).toBe(6);
  });
  it("exposes the actual current unit and ignores late previous-unit acknowledgements", async () => {
    const tracker = create(bind());
    await tracker.start();
    let resolve!: (value: unknown) => void;
    api.put.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    tracker.onPageView(3);
    const writing = tracker.flushProgress();
    await flush();
    tracker.setContentSource("epub:book:2");
    expect(tracker.getCurrentSourceId()).toBe("epub:book:2");
    resolve({ source_id: "epub:book@u3:1" });
    await writing;
    expect(tracker.getCurrentSourceId()).toBe("epub:book:2");
    await tracker.end();
    tracker.setContentSource(id);
    expect(tracker.getCurrentSourceId()).toBe("epub:book:2");
  });
  it("saves a pre-debounce anchor under A when ending after a switch to B", async () => {
    const a = bind(),
      tracker = create(a);
    await tracker.start();
    tracker.onSentenceView(7);
    const b = bind("b");
    await tracker.end();
    expect(pending(a)?.anchor.index).toBe(7);
    expect(pending(b)).toBeNull();
    expect(api.put).not.toHaveBeenCalled();
    tracker.onSentenceView(99);
    await tracker.flushProgress();
    expect(pending(a)?.anchor.index).toBe(7);
  });
  it("writes the newest cursor locally before a hung HTTP request and drains on its deadline", async () => {
    const a = bind(),
      tracker = create(a);
    await tracker.start();
    api.put.mockImplementationOnce(() => new Promise(() => {}));
    tracker.setAnchor({ kind: "sentence", index: 2 }, { immediate: true });
    await flush();
    tracker.setAnchor({ kind: "sentence", index: 9 }, { immediate: true });
    await flush();
    expect(pending(a)?.anchor.index).toBe(9);
    expect(api.put).toHaveBeenCalledTimes(1);
    const signal = api.put.mock.calls[0][2].signal as AbortSignal;
    await vi.advanceTimersByTimeAsync(15_000);
    await flush();
    expect(signal.aborted).toBe(true);
    expect(api.put).toHaveBeenCalledTimes(2);
    expect(api.put.mock.calls[1][1].anchor.index).toBe(9);
    expect(pending(a)).toBeNull();
  });
  it("does not let a late A reply clear or publish a newer A cursor after A -> B -> A", async () => {
    let resolve!: (value: unknown) => void;
    api.put.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const a = bind(),
      old = create(a);
    await old.start();
    old.setAnchor({ kind: "sentence", index: 4 }, { immediate: true });
    await flush();
    bind("b");
    const nextA = bind(),
      next = create(nextA);
    api.put.mockRejectedValue({ status: 503 });
    await next.start();
    next.setAnchor({ kind: "sentence", index: 8 }, { immediate: true });
    await flush();
    const changed = vi.fn(),
      unsubscribe = subscribeContentProgressChanged(changed);
    resolve({ source_id: id });
    await flush();
    expect(pending(nextA)?.anchor.index).toBe(8);
    expect(changed).not.toHaveBeenCalled();
    unsubscribe();
  });
  it.each([401, 403, 409, 429])(
    "retains unacknowledged progress after HTTP %s",
    async (status) => {
      const binding = bind(),
        denied = vi.fn(),
        tracker = create(binding, denied);
      await tracker.start();
      api.put.mockRejectedValue({ status });
      tracker.onSentenceView(6);
      await tracker.flushProgress();
      expect(pending(binding)?.anchor.index).toBe(6);
      if (status === 401 || status === 403)
        expect(denied).toHaveBeenCalledWith(status);
      else expect(denied).not.toHaveBeenCalled();
    },
  );
  it("keeps a real dirty cursor when a suppressed layout reports zero", async () => {
    const tracker = create(bind());
    await tracker.start();
    tracker.onSentenceView(4);
    tracker.setProgressSuppressed(true);
    tracker.onSentenceView(0);
    tracker.setProgressSuppressed(false);
    await tracker.flushProgress();
    expect(api.put.mock.calls[0][1].anchor.index).toBe(4);
  });
  it("retries local persistence failure without sending an unpersisted write", async () => {
    const tracker = create(bind());
    await tracker.start();
    storage.setItem.mockImplementationOnce(() => {
      throw new Error("disk failed");
    });
    tracker.onSentenceView(5);
    await tracker.flushProgress();
    expect(api.put).not.toHaveBeenCalled();
    await tracker.flushProgress();
    expect(api.put.mock.calls[0][1].anchor.index).toBe(5);
  });
  it("reserves activity before concurrent blur/exit flushes", async () => {
    const tracker = create(bind());
    await tracker.start();
    await vi.advanceTimersByTimeAsync(2_000);
    tracker.onInteraction();
    const first = tracker.flushActivity(),
      second = tracker.flushActivity();
    await Promise.all([first, second]);
    expect(api.post).toHaveBeenCalledTimes(1);
    expect(api.post.mock.calls[0][1].active_seconds_delta).toBe(2);
  });
});
