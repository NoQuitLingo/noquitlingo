import * as React from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCacheScope } from "../clientCache/identity";
import { setPlatformAdapter } from "../platform/adapter";
import {
  createReadingProgressBinding,
  type ReadingProgressBinding,
} from "../utils/readingProgressBinding";
import { useReadingTracker } from "./useReadingTracker";
import {
  prepareReadingProgressReplay,
  writeReadingProgressOutbox,
} from "../utils/readingProgressOutbox";

const mocks = vi.hoisted(() => ({
  put: vi.fn(),
  activity: vi.fn(),
  changed: vi.fn(),
  feedback: vi.fn(),
}));
vi.mock("@noquitlingo/api", async () => ({
  contentProgressApi: { putProgress: mocks.put, postActivity: mocks.activity },
  ...(await import("../../../api/src/requestDeadline")),
}));
vi.mock("../utils/contentProgressEvents", () => ({
  notifyContentProgressChanged: mocks.changed,
}));
vi.mock("../utils/actionFailureFeedback", () => ({
  reportSharedActionFailure: mocks.feedback,
}));
(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const flush = async () => {
  for (let i = 0; i < 30; i++) await Promise.resolve();
};
const data = new Map<string, string>();
const storage = {
  getItem: vi.fn(async (key: string) => data.get(key) ?? null),
  setItem: vi.fn(async (key: string, value: string) => {
    data.set(key, value);
  }),
  removeItem: vi.fn(async (key: string) => {
    data.delete(key);
  }),
};
let generation = 0;
const bind = (account = "a") => {
  const captured = ++generation;
  return createReadingProgressBinding(
    createCacheScope("https://reader.test", account),
    () => generation === captured,
  );
};
let tracker: ReturnType<typeof useReadingTracker>;
let tree: ReturnType<typeof create> | undefined;
function Harness({
  binding,
  enabled = true,
}: {
  binding: ReadingProgressBinding;
  enabled?: boolean;
}) {
  tracker = useReadingTracker({
    articleId: "epub:book:1",
    articleTitle: "Book",
    sentences: [],
    binding,
    enabled,
  });
  return null;
}
const mount = async (binding: ReadingProgressBinding, enabled = true) => {
  await act(async () => {
    tree = create(<Harness binding={binding} enabled={enabled} />);
    await flush();
  });
};
const pending = (binding: ReadingProgressBinding) => {
  const raw = data.get(binding.pendingKey("epub", "epub:book:1"));
  return raw ? JSON.parse(raw) : null;
};
beforeEach(() => {
  vi.useFakeTimers();
  data.clear();
  vi.clearAllMocks();
  mocks.put.mockReset().mockResolvedValue({
    source_type: "epub",
    source_id: "epub:book:1",
    is_completed: false,
  });
  mocks.activity.mockReset().mockResolvedValue({ ok: true });
  setPlatformAdapter({
    storage,
    visibility: { onVisibilityChange: () => () => {} },
  });
});

it("rejects an enabled tracker without explicit identity before reading storage or sending HTTP", async () => {
  await expect(
    mount(undefined as unknown as ReadingProgressBinding),
  ).rejects.toThrow("Reading tracking requires an explicit account binding");
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(mocks.put).not.toHaveBeenCalled();
  expect(mocks.activity).not.toHaveBeenCalled();
});
it("allows an unbound disabled preview but grants none of its callbacks write authority", async () => {
  await mount(undefined as unknown as ReadingProgressBinding, false);
  await act(async () => {
    tracker.setProgressSuppressed(false);
    tracker.setContentSource("epub:other:1");
    tracker.onSentenceView(3, { immediate: true });
    tracker.onWordClick();
    tracker.onInteraction();
    await tracker.flushProgress();
    await tracker.flushActivity();
    await flush();
  });
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(mocks.put).not.toHaveBeenCalled();
  expect(mocks.activity).not.toHaveBeenCalled();
});
afterEach(async () => {
  await act(async () => {
    tree?.unmount();
    tree = undefined;
    await flush();
  });
  vi.useRealTimers();
});

describe("account-bound Reading writes", () => {
  it("does not replay a prepared startup receipt through ordinary PUT", async () => {
    const a = bind();
    const receipt = await writeReadingProgressOutbox(storage, a, {
      source_type: "epub",
      source_id: "epub:book:1",
      anchor: { kind: "sentence", index: 7 },
    });
    await prepareReadingProgressReplay(
      storage,
      a,
      receipt,
      {
        source_type: "epub",
        source_id: "epub:book:1",
        requested_source_id: "epub:book:1",
        anchor: { kind: "sentence", index: 7 },
        total: 100,
        content_version: "a".repeat(64),
        progress_version: "b".repeat(64),
        progress: {
          source_type: "epub",
          source_id: "epub:book:1",
          anchor: null,
          is_completed: false,
        },
      },
      new AbortController().signal,
    );
    const raw = data.get(receipt.key);
    await mount(a);
    expect(mocks.put).not.toHaveBeenCalled();
    expect(data.get(receipt.key)).toBe(raw);
  });

  it.each(["startup", "new write"])(
    "mismatched %s acknowledgement retains the original identity and pending record",
    async (kind) => {
      const a = bind();
      mocks.put.mockResolvedValue({
        source_type: "epub",
        source_id: "epub:other:0",
      });
      if (kind === "startup")
        await writeReadingProgressOutbox(storage, a, {
          source_type: "epub",
          source_id: "epub:book:1",
          anchor: { kind: "sentence", index: 5 },
        });
      await mount(a);
      if (kind === "new write")
        await act(async () => {
          tracker.onSentenceView(5, { immediate: true });
          await flush();
        });
      expect(pending(a)?.anchor.index).toBe(5);
      expect(mocks.changed).not.toHaveBeenCalled();
      await act(async () => {
        tracker.onSentenceView(8, { immediate: true });
        await flush();
      });
      expect(mocks.put.mock.calls.at(-1)?.[0].source_id).toBe("epub:book:1");
      expect(pending(a)?.anchor.index).toBe(8);
    },
  );

  it("skips a queued intermediate receipt and flush waits for the already queued immediate save", async () => {
    const a = bind();
    let release!: (value: unknown) => void;
    mocks.put.mockImplementationOnce(
      () =>
        new Promise((done) => {
          release = done;
        }),
    );
    await mount(a);
    await act(async () => {
      tracker.onSentenceView(2, { immediate: true });
      await flush();
    });
    let drained = false;
    await act(async () => {
      tracker.onSentenceView(4, { immediate: true });
      tracker.onSentenceView(9, { immediate: true });
      void tracker.flushProgress().then(() => {
        drained = true;
      });
      await flush();
    });
    expect(drained).toBe(false);
    expect(pending(a)?.anchor.index).toBe(9);
    await act(async () => {
      release({ source_type: "epub", source_id: "epub:book:1" });
      await flush();
    });
    expect(
      mocks.put.mock.calls.map(([request]) => request.anchor.index),
    ).toEqual([2, 9]);
    expect(drained).toBe(true);
    expect(pending(a)).toBeNull();
  });

  it("flushes pre-debounce progress into the original account on switch, without sending as the new account", async () => {
    const a = bind();
    await mount(a);
    await act(async () => {
      tracker.onSentenceView(7);
    });
    const old = tracker;
    const b = bind("b");
    await act(async () => {
      tree!.update(<Harness binding={b} />);
      await flush();
    });
    expect(pending(a)?.anchor.index).toBe(7);
    expect(pending(b)).toBeNull();
    expect(mocks.put).not.toHaveBeenCalled();
    await act(async () => {
      old.onSentenceView(99);
      old.setContentSource("epub:wrong:1");
      tracker.onSentenceView(3, { immediate: true });
      await flush();
    });
    expect(mocks.put).toHaveBeenCalledTimes(1);
    expect(mocks.put.mock.calls[0][0]).toMatchObject({
      source_id: "epub:book:1",
      anchor: { index: 3 },
    });
    expect(pending(a)?.anchor.index).toBe(7);
  });
  it("preserves newer pending progress while an earlier HTTP request hangs, then drains on deadline", async () => {
    mocks.put.mockImplementationOnce(() => new Promise(() => {}));
    const a = bind();
    await mount(a);
    await act(async () => {
      tracker.onSentenceView(2, { immediate: true });
      await flush();
      tracker.onSentenceView(9, { immediate: true });
      await flush();
    });
    expect(pending(a)?.anchor.index).toBe(9);
    expect(mocks.put).toHaveBeenCalledTimes(1);
    const signal = mocks.put.mock.calls[0][1].signal as AbortSignal;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_000);
      await flush();
    });
    expect(signal.aborted).toBe(true);
    expect(mocks.put).toHaveBeenCalledTimes(2);
    expect(mocks.put.mock.calls[1][0].anchor.index).toBe(9);
    expect(pending(a)).toBeNull();
  });
  it("a late A reply cannot publish an event or clear a new A outbox after A -> B -> A", async () => {
    let resolveOld!: (value: unknown) => void;
    mocks.put.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve;
        }),
    );
    const a = bind();
    await mount(a);
    await act(async () => {
      tracker.onSentenceView(4, { immediate: true });
      await flush();
    });
    const b = bind("b");
    await act(async () => {
      tree!.update(<Harness binding={b} />);
      await flush();
    });
    mocks.put.mockRejectedValue({ status: 503 });
    const nextA = bind();
    await act(async () => {
      tree!.update(<Harness binding={nextA} />);
      await flush();
    });
    await act(async () => {
      tracker.onSentenceView(8, { immediate: true });
      await flush();
    });
    const newerRaw = data.get(nextA.pendingKey("epub", "epub:book:1"));
    expect(pending(nextA)?.anchor.index).toBe(8);
    await act(async () => {
      resolveOld({ source_id: "epub:book:1" });
      await flush();
    });
    expect(data.get(nextA.pendingKey("epub", "epub:book:1"))).toBe(newerRaw);
    expect(mocks.changed).not.toHaveBeenCalled();
  });
  it.each([401, 409, 429])(
    "retains unacknowledged business progress on HTTP %s",
    async (status) => {
      mocks.put.mockRejectedValue({ status });
      const a = bind();
      await mount(a);
      await act(async () => {
        tracker.onSentenceView(6, { immediate: true });
        await flush();
      });
      expect(pending(a)?.anchor.index).toBe(6);
      expect(mocks.changed).not.toHaveBeenCalled();
    },
  );
  it("keeps dirty progress for retry when local storage fails and reports a safe operation", async () => {
    const a = bind();
    await mount(a);
    storage.setItem.mockRejectedValueOnce(new Error("private disk path"));
    await act(async () => {
      tracker.onSentenceView(5, { immediate: true });
      await flush();
    });
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.feedback).toHaveBeenCalledWith(expect.any(Error), {
      operation: "reading.progress.pending_write",
      severity: "warning",
    });
    await act(async () => {
      await tracker.flushProgress();
    });
    expect(mocks.put.mock.calls[0][0].anchor.index).toBe(5);
  });
  it("does not write a preview's default zero before live state enables tracking", async () => {
    const a = bind();
    await mount(a, false);
    await act(async () => {
      tracker.onSentenceView(0);
      await vi.advanceTimersByTimeAsync(1500);
      await flush();
    });
    expect(mocks.put).not.toHaveBeenCalled();
    expect(data.size).toBe(0);
    await act(async () => {
      tree!.update(<Harness binding={a} />);
      await flush();
    });
    await act(async () => {
      tracker.onSentenceView(12, { immediate: true });
      await flush();
    });
    expect(mocks.put.mock.calls[0][0].anchor.index).toBe(12);
  });
});
