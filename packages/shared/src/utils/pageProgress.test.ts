import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPageProgressController,
  pageProgressKey,
  parsePageBookmark,
  type PageProgressIdentity,
} from "./pageProgress";
import { createPageProgressStore } from "./pageProgressStore";

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const identity: PageProgressIdentity = {
  scope: "alice@backend",
  sourceType: "comic",
  sourceId: "comic:book:0",
  revision: `sha256:${"a".repeat(64)}`,
  pageCount: 100,
};
let disk: Map<string, string>;
let store: ReturnType<typeof createPageProgressStore>;
let online: boolean,
  allowed: boolean,
  page: number | null,
  version: number,
  completed: boolean;
let afterPost: (() => Promise<void>) | undefined;
const token = () => String(version).padStart(64, "0");
const payload = () => ({
  source_type: identity.sourceType,
  source_id: identity.sourceId,
  document_revision: identity.revision,
  progress_version: token(),
  anchor: page === null ? null : { kind: "page", index: page },
  is_completed: completed,
});
const request = vi.fn(async (_path: string, init?: RequestInit) => {
  if (!online) throw new TypeError("offline");
  if (init?.method === "POST") {
    const data = JSON.parse(init.body as string);
    if (data.progress_version !== token()) {
      if (data.anchor.index === page && (!data.is_completed || completed))
        return Response.json(payload());
      return new Response(null, { status: 409 });
    }
    page = data.anchor.index;
    completed ||= data.is_completed;
    version++;
    const result = payload();
    await afterPost?.();
    return Response.json(result);
  }
  return Response.json(payload());
});
const controller = () =>
  createPageProgressController({
    identity,
    store,
    request,
    isCurrent: () => allowed,
  });
const row = () =>
  parsePageBookmark(
    pageProgressKey(identity),
    disk.get(pageProgressKey(identity)) ?? null,
  )!;
async function open() {
  const owner = controller();
  await owner.open();
  await owner.sync();
  return owner;
}
beforeEach(() => {
  disk = new Map();
  store = createPageProgressStore({
    getItem: (key) => disk.get(key) ?? null,
    setItem: (key, value) => {
      disk.set(key, value);
    },
    keys: () => [...disk.keys()],
  });
  online = true;
  allowed = true;
  page = 20;
  version = 1;
  completed = false;
  afterPost = undefined;
  request.mockClear();
});

describe("durable page bookmarks", () => {
  it("restores after disconnect, navigation, process restart, and reconnect", async () => {
    const first = await open();
    expect(first.getSnapshot().resume?.pageIndex).toBe(20);
    online = false;
    await first.save(30);
    await first.sync();
    first.dispose();
    const second = await open();
    expect(second.getSnapshot().resume?.pageIndex).toBe(30);
    expect(second.getSnapshot().localSaveFailed).toBe(false);
    expect(row().pending).toBe(true);
    online = true;
    await second.sync();
    expect(page).toBe(30);
    expect(row().pending).toBe(false);
    second.dispose();
    online = false;
    const third = await open();
    expect(third.getSnapshot().resume?.pageIndex).toBe(30);
    third.dispose();
  });
  it("does not save an initial default page or invent a bookmark on failed live read", async () => {
    online = false;
    const owner = await open();
    expect(owner.getSnapshot().ready).toBe(true);
    expect(owner.getSnapshot().resume).toBeUndefined();
    expect(disk.size).toBe(0);
    await owner.save(5);
    expect(row().pageIndex).toBe(5);
    owner.dispose();
  });
  it("never silently overwrites a different remote position without an observed base", async () => {
    online = false;
    const first = await open();
    await first.save(30);
    first.dispose();
    online = true;
    const second = await open();
    expect(second.getSnapshot().conflict).toEqual({
      localPage: 30,
      remotePage: 20,
    });
    expect(page).toBe(20);
    await second.choose("local");
    await second.sync();
    expect(page).toBe(30);
    expect(row().pending).toBe(false);
    second.dispose();
  });
  it("preserves two independently changed positions and applies an explicit remote choice", async () => {
    const first = await open();
    online = false;
    await first.save(30);
    first.dispose();
    page = 50;
    version++;
    online = true;
    const second = await open();
    expect(second.getSnapshot().conflict).toEqual({
      localPage: 30,
      remotePage: 50,
    });
    expect(await second.choose("remote")).toBe(50);
    expect(row().pageIndex).toBe(50);
    expect(row().pending).toBe(false);
    second.dispose();
  });
  it("does not interrupt active navigation with a late remote position", async () => {
    const owner = await open();
    online = false;
    await owner.save(30);
    page = 50;
    version++;
    online = true;
    await owner.sync();
    expect(owner.getSnapshot().resume?.pageIndex).toBe(30);
    expect(owner.getSnapshot().conflict).toBeNull();
    expect(row().pending).toBe(true);
    owner.dispose();
  });
  it("keeps a newer page and recovers a sent ancestor's lost ACK after restart", async () => {
    const first = await open();
    let release!: () => void;
    afterPost = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    await first.save(30);
    await vi.waitFor(() => expect(page).toBe(30));
    await first.save(40);
    expect(row().pageIndex).toBe(40);
    expect(row().sent?.pageIndex).toBe(30);
    first.dispose();
    release();
    afterPost = undefined;
    const second = await open();
    await vi.waitFor(() => expect(page).toBe(40));
    await vi.waitFor(() => expect(row().pending).toBe(false));
    expect(second.getSnapshot().conflict).toBeNull();
    second.dispose();
  });
  it("preserves completion while moving backwards offline", async () => {
    const owner = await open();
    online = false;
    await owner.save(99);
    await owner.save(10);
    await owner.sync();
    expect(row().completed).toBe(true);
    expect(row().pageIndex).toBe(10);
    online = true;
    await owner.sync();
    expect(page).toBe(10);
    expect(completed).toBe(true);
    owner.dispose();
  });
  it("does not lose completion when choosing the other device's earlier page", async () => {
    const first = await open();
    online = false;
    await first.save(99);
    first.dispose();
    page = 50;
    version++;
    online = true;
    const second = await open();
    await second.choose("remote");
    await second.sync();
    expect(page).toBe(50);
    expect(completed).toBe(true);
    expect(row().completed).toBe(true);
    second.dispose();
  });
  it("drains navigation accepted during an initial held remote read", async () => {
    page = null;
    let release!: () => void;
    const original = request.getMockImplementation()!;
    request.mockImplementationOnce(async (...args) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      return original(...args);
    });
    const owner = controller();
    await owner.open();
    await vi.waitFor(() => expect(release).toBeTypeOf("function"));
    await owner.save(30);
    release();
    await owner.sync();
    expect(page).toBe(30);
    expect(row().pending).toBe(false);
    owner.dispose();
  });
  it("restores the saved page after a transient local read failure", async () => {
    const previous = await open();
    online = false;
    await previous.save(30);
    await previous.dispose();
    vi.spyOn(store, "read").mockRejectedValueOnce(
      new Error("native reply lost"),
    );

    const reopened = await open();
    expect(reopened.getSnapshot()).toMatchObject({
      resume: { pageIndex: 30 },
      localSaveFailed: false,
    });
    await reopened.dispose();
  });

  it.each([1, 2])(
    "confirms a committed bookmark when attempt %i loses its reply",
    async (attempt) => {
      const owner = await open();
      online = false;
      const release = deferred<boolean>();
      const apply = store.compareAndSet.bind(store);
      const compareAndSet = vi.spyOn(store, "compareAndSet");
      if (attempt === 2)
        compareAndSet.mockImplementationOnce(() => release.promise);
      compareAndSet.mockImplementationOnce(async (...args) => {
        await apply(...args);
        return release.promise;
      });
      vi.useFakeTimers();
      try {
        const saved = owner.save(30);
        await vi.advanceTimersByTimeAsync(attempt * 2_000);
        await saved;
        expect(compareAndSet).toHaveBeenCalledTimes(attempt);
        expect(row()).toMatchObject({ pageIndex: 30, pending: true });
        expect(owner.getSnapshot().localSaveFailed).toBe(false);
      } finally {
        release.resolve(true);
        await owner.dispose();
        vi.useRealTimers();
      }
    },
  );

  it("publishes the bookmark when the first write lands just before its retry", async () => {
    const owner = await open();
    online = false;
    const release = deferred<boolean>();
    const apply = store.compareAndSet.bind(store);
    const cas = vi
      .spyOn(store, "compareAndSet")
      .mockImplementationOnce(() => release.promise)
      .mockImplementationOnce(async (...args) => {
        release.resolve(await apply(...args));
        return apply(...args);
      });
    vi.useFakeTimers();
    try {
      const saved = owner.save(30);
      await vi.advanceTimersByTimeAsync(2_000);
      await saved;
      expect(cas).toHaveBeenCalledTimes(2);
      expect(row().pageIndex).toBe(30);
      expect(owner.getSnapshot()).toMatchObject({
        resume: { pageIndex: 30 },
        localSaveFailed: false,
      });
    } finally {
      release.resolve(false);
      await owner.dispose();
      vi.useRealTimers();
    }
  });

  it("keeps a newer durable page after an older write loses its reply", async () => {
    const first = await open();
    online = false;
    const second = await open();
    const applied = deferred();
    const reply = deferred<boolean>();
    const apply = store.compareAndSet.bind(store);
    const cas = vi
      .spyOn(store, "compareAndSet")
      .mockImplementationOnce(async (...args) => {
        await apply(...args);
        applied.resolve();
        return reply.promise;
      });
    const older = first.save(30);
    await applied.promise;
    await second.save(40);
    reply.reject(new Error("native reply lost"));
    await older;
    await first.retry();
    expect(row().pageIndex).toBe(40);
    expect(cas).toHaveBeenCalledTimes(2);
    await Promise.all([first.dispose(), second.dispose()]);
  });

  it("reports local storage failure and retries without losing the current page", async () => {
    const owner = await open();
    const original = store.compareAndSet;
    store.compareAndSet = vi.fn(async () => {
      throw new Error("disk full");
    });
    await expect(owner.save(30)).rejects.toThrow();
    expect(owner.getSnapshot().localSaveFailed).toBe(true);
    expect(row().pageIndex).toBe(20);
    store.compareAndSet = original;
    await owner.retry();
    expect(owner.getSnapshot().localSaveFailed).toBe(false);
    expect(row().pageIndex).toBe(30);
    owner.dispose();
  });
  it("retires old callbacks without deleting account-bound business records", async () => {
    const owner = await open();
    online = false;
    await owner.save(30);
    allowed = false;
    expect(owner.canWrite()).toBe(false);
    online = true;
    await owner.sync();
    expect(page).toBe(20);
    expect(row().pending).toBe(true);
    owner.dispose();
  });
  it("aborts immediately and idempotently drains accepted saves, not a held remote response", async () => {
    const owner = await open();
    const remoteEntered = deferred<AbortSignal>();
    const remoteRelease = deferred();
    const respond = request.getMockImplementation()!;
    request.mockImplementationOnce(async (path, init) => {
      remoteEntered.resolve(init!.signal!);
      await remoteRelease.promise;
      return respond(path, init);
    });
    const remoteFlight = owner.sync();
    const signal = await remoteEntered.promise;
    const localEntered = deferred();
    const localRelease = deferred();
    const commit = store.compareAndSet;
    vi.spyOn(store, "compareAndSet").mockImplementationOnce(async (...args) => {
      localEntered.resolve();
      await localRelease.promise;
      return commit(...args);
    });
    const first = owner.save(30);
    const last = owner.save(40);
    await localEntered.promise;
    const drain = owner.dispose();
    expect(owner.dispose()).toBe(drain);
    expect(signal.aborted).toBe(true);
    expect(owner.canWrite()).toBe(false);
    let drained = false;
    void drain.then(() => {
      drained = true;
    });
    expect(drained).toBe(false);
    localRelease.resolve();
    await Promise.all([first, last, drain]);
    expect(drained).toBe(true);
    expect(row()).toMatchObject({ pageIndex: 40, pending: true });
    // No ACK (or even a completed GET) is needed to retire local ownership.
    expect(
      request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(0);
    remoteRelease.resolve();
    await remoteFlight;
    await owner.save(50);
    expect(row().pageIndex).toBe(40);
  });

  it("fulfills disposal after a rejected accepted write without an unhandled rejection or retry", async () => {
    const owner = await open();
    const entered = deferred();
    const release = deferred<boolean>();
    vi.spyOn(store, "compareAndSet").mockImplementationOnce(() => {
      entered.resolve();
      return release.promise;
    });
    // The controller must observe failure even when a retired caller no longer waits.
    void owner.save(30);
    await entered.promise;
    const drain = owner.dispose();
    release.reject(new Error("storage unavailable"));
    await expect(drain).resolves.toBeUndefined();
    expect(row()).toMatchObject({ pageIndex: 20, pending: false });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each(["commit", "reject"] as const)(
    "observes an actual local %s after the save deadline before completing disposal",
    async (outcome) => {
      const owner = await open();
      const entered = deferred();
      const release = deferred();
      const commit = store.compareAndSet;
      vi.spyOn(store, "compareAndSet").mockImplementationOnce(
        async (...args) => {
          entered.resolve();
          await release.promise;
          return commit(...args);
        },
      );
      vi.useFakeTimers();
      try {
        const saved = owner.save(30).then(
          () => "saved",
          () => "failed",
        );
        await entered.promise;
        const drain = owner.dispose();
        let drained = false;
        void drain.then(() => {
          drained = true;
        });
        await vi.advanceTimersByTimeAsync(2_000);
        expect(await saved).toBe("failed");
        expect(drained).toBe(false);
        if (outcome === "commit") release.resolve();
        else release.reject(new Error("storage unavailable"));
        await expect(drain).resolves.toBeUndefined();
        expect(owner.dispose()).toBe(drain);
        expect(row()).toMatchObject({
          pageIndex: outcome === "commit" ? 30 : 20,
          pending: outcome === "commit",
        });
        expect(request).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    },
  );

  it("retains malformed records rather than treating them as an empty bookmark", async () => {
    disk.set(pageProgressKey(identity), "corrupt");
    const owner = await open();
    expect(owner.getSnapshot().localSaveFailed).toBe(true);
    expect(disk.get(pageProgressKey(identity))).toBe("corrupt");
    owner.dispose();
  });
});
