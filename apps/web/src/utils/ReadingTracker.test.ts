import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  subscribeContentProgressChanged,
  createReadingProgressBinding,
  readReadingProgressOutbox,
} from "@noquitlingo/shared";
import { createCacheScope } from "@noquitlingo/shared/client-cache";

import { ACCOUNT_REGISTRY_STORAGE_KEY } from "../auth/accountProfiles";
import ReadingTracker from "./ReadingTracker";
import { getWebReadingProgressStorage } from "./webReadingProgressStorage";

const binding = () =>
  createReadingProgressBinding(
    createCacheScope("http://backend.test", "acct_active"),
    () => true,
  );

vi.mock("./analyticsTracker", () => ({
  trackEvent: vi.fn(),
}));

class MemoryStorage implements Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
> {
  private values = new Map<string, string>();

  get length() {
    return this.values.size;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }

  keys() {
    return Array.from(this.values.keys());
  }
}

function createTracker(api: ConstructorParameters<typeof ReadingTracker>[1]) {
  return new ReadingTracker(
    {
      id: "epub:book id:0",
      source_type: "epub",
      title: "Test",
      sentences: ["one", "two", "three"],
    },
    api,
    binding(),
  );
}

describe("ReadingTracker", () => {
  let storage: MemoryStorage;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-04-30T10:00:00.000Z"));
    storage = new MemoryStorage();
    storage.setItem(
      ACCOUNT_REGISTRY_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        activeAccountId: "acct_active",
        accounts: [
          {
            id: "acct_active",
            email: "a@test.com",
            backendBaseUrl: "http://backend.test",
            status: "active",
            createdAt: "2026-04-30T00:00:00.000Z",
            lastUsedAt: "2026-04-30T00:00:00.000Z",
          },
        ],
        tokensByAccountId: {},
        migratedLegacy: true,
      }),
    );

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        localStorage: storage,
      },
    });
    Object.defineProperty(globalThis, "localStorage", {
      configurable: true,
      value: storage,
    });
    Object.defineProperty(globalThis, "location", {
      configurable: true,
      value: { href: "http://app.test/reading" },
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        hidden: false,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("writes sentence anchors through content progress", async () => {
    const progressListener = vi.fn();
    const unsubscribe = subscribeContentProgressChanged(progressListener);
    const api = {
      post: vi.fn().mockResolvedValue({ status: "ok" }),
      put: vi.fn().mockResolvedValue({
        source_type: "epub",
        source_id: "epub:book id:0",
        anchor: { kind: "sentence", index: 2 },
        updated_at: "2026-04-30T10:00:00Z",
      }),
    };
    const tracker = createTracker(api);

    await tracker.start();
    tracker.setAnchor({ kind: "sentence", index: 2 });
    await tracker.flushProgress();
    await vi.advanceTimersByTimeAsync(30_000);

    expect(api.put).toHaveBeenCalledWith(
      "/api/content/progress",
      {
        source_type: "epub",
        source_id: "epub:book id:0",
        anchor: { kind: "sentence", index: 2 },
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(progressListener).toHaveBeenCalledWith({
      sourceType: "epub",
      sourceId: "epub:book id:0",
      status: "progress",
      origin: "web",
    });
    unsubscribe();
  });

  it("posts reading activity deltas separately from progress", async () => {
    const api = {
      post: vi.fn().mockResolvedValue({ status: "ok" }),
      put: vi.fn().mockResolvedValue({}),
    };
    const tracker = createTracker(api);

    await tracker.start();
    tracker.setAnchor({ kind: "sentence", index: 2 });
    await vi.advanceTimersByTimeAsync(20_000);
    tracker.recordInteraction();
    await tracker.flushActivity();

    expect(api.post).toHaveBeenCalledWith(
      "/api/content/activity",
      {
        source_type: "epub",
        source_id: "epub:book id:0",
        mode: "reading",
        local_date: "2026-04-30",
        active_seconds_delta: 20,
        event_id: expect.any(String),
        anchor: { kind: "sentence", index: 2 },
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("does not backfill the idle threshold window when interaction resumes after inactivity", async () => {
    const api = {
      post: vi.fn().mockResolvedValue({ status: "ok" }),
      put: vi.fn().mockResolvedValue({}),
    };
    const tracker = createTracker(api);

    await tracker.start();
    await vi.advanceTimersByTimeAsync(31_000);
    tracker.recordInteraction();
    await tracker.flushActivity();

    expect(api.post).not.toHaveBeenCalledWith(
      "/api/content/activity",
      expect.objectContaining({ active_seconds_delta: 30 }),
    );
    expect(tracker.getStats().pendingActivitySeconds).toBe(0);
  });

  it("retains rejected business progress for explicit correction", async () => {
    const validationError = Object.assign(new Error("invalid anchor"), {
      status: 400,
    });
    const api = {
      post: vi.fn().mockResolvedValue({ status: "ok" }),
      put: vi.fn().mockRejectedValue(validationError),
    };
    const tracker = createTracker(api);

    tracker.setAnchor({ kind: "sentence", index: 99 });
    await tracker.flushProgress();

    expect(storage.keys()).toContainEqual(
      expect.stringContaining("content-progress-pending"),
    );
  });

  it("stores network failures under an account and backend scoped pending key", async () => {
    const api = {
      post: vi.fn().mockResolvedValue({ status: "ok" }),
      put: vi.fn().mockRejectedValue(new TypeError("offline")),
    };
    const tracker = createTracker(api);

    tracker.setAnchor({ kind: "sentence", index: 1 });
    await tracker.flushProgress();

    const pendingKey = storage
      .keys()
      .find((key) => key.includes("content-progress-pending"));
    expect(pendingKey).toContain("acct_active");
    expect(pendingKey).toContain(encodeURIComponent("http://backend.test"));
    expect(pendingKey).toContain(encodeURIComponent("epub:book id:0"));
    expect(JSON.parse(storage.getItem(pendingKey || "") || "{}")).toMatchObject(
      {
        source_type: "epub",
        source_id: "epub:book id:0",
        anchor: { kind: "sentence", index: 1 },
        attempt_count: 0,
      },
    );
  });

  it("retries scoped pending progress when tracking starts", async () => {
    const pendingKey = [
      "lumoralingo:content-progress-pending:v1",
      "acct_active",
      encodeURIComponent("http://backend.test"),
      "epub",
      encodeURIComponent("epub:book id:0"),
    ].join(":");
    storage.setItem(
      pendingKey,
      JSON.stringify({
        source_type: "epub",
        source_id: "epub:book id:0",
        anchor: { kind: "sentence", index: 2 },
        saved_at: "2026-04-30T10:00:00.000Z",
        attempt_count: 1,
      }),
    );
    const api = {
      post: vi.fn().mockResolvedValue({ status: "ok" }),
      put: vi.fn().mockResolvedValue({
        source_type: "epub",
        source_id: "epub:book id:0",
        anchor: { kind: "sentence", index: 2 },
        updated_at: "2026-04-30T10:00:00Z",
      }),
    };
    const tracker = createTracker(api);

    await tracker.start();

    expect(api.put).toHaveBeenCalledWith(
      "/api/content/progress",
      {
        source_type: "epub",
        source_id: "epub:book id:0",
        anchor: { kind: "sentence", index: 2 },
      },
      { signal: expect.any(AbortSignal) },
    );
    expect(storage.getItem(pendingKey)).toBeNull();
  });

  it("exposes explicitly bound pending progress for same-device restore", async () => {
    const pendingKey = [
      "lumoralingo:content-progress-pending:v1",
      "acct_active",
      encodeURIComponent("http://backend.test"),
      "epub",
      encodeURIComponent("epub:book id:0"),
    ].join(":");
    storage.setItem(
      pendingKey,
      JSON.stringify({
        source_type: "epub",
        source_id: "epub:book id:0",
        anchor: { kind: "page", index: 4 },
        saved_at: "2026-04-30T10:00:00.000Z",
        attempt_count: 1,
      }),
    );

    expect(
      (
        await readReadingProgressOutbox(
          getWebReadingProgressStorage(),
          binding(),
          "epub",
          "epub:book id:0",
        )
      )?.request.anchor,
    ).toEqual({ kind: "page", index: 4 });
  });

  it("reads only the explicit canonical ID and never guesses alias coordinates", async () => {
    const pendingKey = [
      "lumoralingo:content-progress-pending:v1",
      "acct_active",
      encodeURIComponent("http://backend.test"),
      "epub",
      encodeURIComponent("epub:stable-book:0"),
    ].join(":");
    storage.setItem(
      pendingKey,
      JSON.stringify({
        source_type: "epub",
        source_id: "epub:stable-book:0",
        anchor: { kind: "sentence", index: 6 },
        saved_at: "2026-04-30T10:00:00.000Z",
        attempt_count: 1,
      }),
    );

    expect(
      (
        await readReadingProgressOutbox(
          getWebReadingProgressStorage(),
          binding(),
          "epub",
          "epub:stable-book:0",
        )
      )?.request.anchor,
    ).toEqual({ kind: "sentence", index: 6 });
    expect(
      await readReadingProgressOutbox(
        getWebReadingProgressStorage(),
        binding(),
        "epub",
        "epub:filename-alias:0",
      ),
    ).toBeNull();
  });

  it("suppresses progress writes during imperative restore", async () => {
    const api = {
      post: vi.fn().mockResolvedValue({ status: "ok" }),
      put: vi.fn().mockResolvedValue({}),
    };
    const tracker = createTracker(api);

    tracker.setProgressSuppressed(true);
    tracker.setAnchor({ kind: "sentence", index: 2 }, { immediate: true });
    await tracker.flushProgress();

    expect(api.put).not.toHaveBeenCalled();

    tracker.setProgressSuppressed(false);
    tracker.setAnchor({ kind: "sentence", index: 2 }, { immediate: true });
    await tracker.flushProgress();

    expect(api.put).toHaveBeenCalledWith(
      "/api/content/progress",
      {
        source_type: "epub",
        source_id: "epub:book id:0",
        anchor: { kind: "sentence", index: 2 },
      },
      { signal: expect.any(AbortSignal) },
    );
  });

  it("does not let stale progress responses switch back after content source changes", async () => {
    let markStarted!: () => void;
    const started = new Promise<void>((done) => {
      markStarted = done;
    });
    let resolveFirstPut: (value: unknown) => void = () => {};
    const firstPut = new Promise((resolve) => {
      resolveFirstPut = resolve;
    });
    const api = {
      post: vi.fn().mockResolvedValue({ status: "ok" }),
      put: vi
        .fn()
        .mockImplementationOnce(() => {
          markStarted();
          return firstPut;
        })
        .mockResolvedValue({}),
    };
    const tracker = createTracker(api);

    tracker.setAnchor({ kind: "page", index: 2 });
    tracker.setContentSource("epub:book id:1", "epub", "Next");
    await started;
    expect(api.put).toHaveBeenCalledTimes(1);

    tracker.setAnchor({ kind: "page", index: 0 });
    resolveFirstPut({
      source_type: "epub",
      source_id: "epub:book id:0",
      anchor: { kind: "page", index: 2 },
      updated_at: "2026-04-30T10:00:00Z",
    });
    await firstPut;
    await Promise.resolve();

    tracker.setContentSource("epub:book id:1", "epub", "Next");

    expect(api.put).toHaveBeenCalledTimes(1);
  });
});
