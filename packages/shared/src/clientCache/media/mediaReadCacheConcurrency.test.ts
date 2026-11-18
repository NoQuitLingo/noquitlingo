import { afterEach, expect, it, vi } from "vitest";
import { MediaReadCache } from "./mediaReadCache";
import { createFileMediaStorage } from "./fileMediaStorage";
import type { MediaEntry, MediaFile, MediaFiles, MediaIndex } from "./types";

afterEach(() => vi.useRealTimers());
const key = (id: number) => id.toString(16).padStart(64, "0");
const bytes = Uint8Array.from(
  Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lpT0VQAAAABJRU5ErkJggg==",
    "base64",
  ),
);
const response = () => ({
  status: "modified" as const,
  bytes,
  mime: "image/png" as const,
  cacheable: true,
  etag: '"v1"',
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

function harness() {
  const entries = new Map<string, MediaEntry>();
  const blobs = new Map<string, Uint8Array>();
  const readEntered = deferred<void>();
  const readGate = deferred<void>();
  let holding = false;
  const generations = new Map<string, number>();
  const resourceGenerations = new Map<string, number>();
  const invalidationSequences = new Map<string, number>();
  let sequence = 0;
  const id = (scope: string, resourceKey: string) => `${scope}:${resourceKey}`;
  const generation = (scope: string, resourceKey: string) =>
    Math.max(
      generations.get(scope) ?? 0,
      resourceGenerations.get(id(scope, resourceKey)) ?? 0,
    );
  const index: MediaIndex = {
    read: vi.fn(async (scope, resourceKey) => {
      if (holding) {
        readEntered.resolve();
        await readGate.promise;
      }
      return {
        generation: generation(scope, resourceKey),
        entry: entries.get(id(scope, resourceKey)) ?? null,
      };
    }),
    commit: vi.fn(async (entry, expected) => {
      if (expected !== generation(entry.scope, entry.key)) return "obsolete";
      entries.set(id(entry.scope, entry.key), entry);
      return "stored";
    }),
    invalidate: async (scope, resourceKey) => {
      const next = (invalidationSequences.get(scope) ?? 0) + 1;
      invalidationSequences.set(scope, next);
      if (resourceKey === undefined) generations.set(scope, next);
      else resourceGenerations.set(id(scope, resourceKey), next);
      for (const [entryId, entry] of entries)
        if (
          entry.scope === scope &&
          (resourceKey === undefined || entry.key === resourceKey)
        )
          entries.delete(entryId);
    },
    references: async () => [...entries.values()].map((entry) => entry.fileId),
    usage: async () => ({
      entries: entries.size,
      bytes: [...entries.values()].reduce((sum, entry) => sum + entry.bytes, 0),
    }),
  };
  const files: MediaFiles = {
    matches: async (fileId, bytes) => {
      const stored = blobs.get(fileId);
      return (
        stored?.length === bytes.length &&
        stored.every((byte, i) => byte === bytes[i])
      );
    },
    publish: async (value) => {
      const fileId = `${(++sequence).toString(16).padStart(32, "0")}.image`;
      blobs.set(fileId, value);
      return fileId;
    },
    open: async (fileId) =>
      blobs.has(fileId)
        ? {
            uri: `file:cover/${fileId}`,
            bytes: blobs.get(fileId)!.byteLength,
            release() {},
          }
        : null,
    remove: async (fileId) => {
      blobs.delete(fileId);
    },
    list: async () => [...blobs.keys()],
  };
  // Keep the native file/index owner's real serial queue: pending calls include
  // queued work, not just the one index operation currently executing.
  const storage = createFileMediaStorage(index, files);
  const read = vi.spyOn(storage, "read");
  const commit = vi.spyOn(storage, "commit");
  const cache = new MediaReadCache(storage);
  cache.setScope("alice");
  return {
    cache,
    storage,
    index,
    files,
    read,
    commit,
    entries,
    readEntered,
    hold() {
      holding = true;
    },
    release() {
      holding = false;
      readGate.resolve();
    },
  };
}

it("releases a file opened after its read consumer was cancelled", async () => {
  const h = harness();
  (
    await h.cache.read({ key: key(0), fetch: async () => response() })
  ).file?.release();
  const entered = deferred<void>();
  const file = deferred<MediaFile>();
  h.files.open = async () => {
    entered.resolve();
    return file.promise;
  };
  const controller = new AbortController();
  const pending = expect(
    h.storage.read("alice", key(0), Date.now(), controller.signal),
  ).rejects.toMatchObject({ code: "obsolete" });
  await entered.promise;
  controller.abort();
  const release = vi.fn();
  file.resolve({ uri: "file:late", bytes: bytes.length, release });
  await pending;
  expect(release).toHaveBeenCalledOnce();
  h.cache.dispose();
});

it("recovers cached covers after a late successful write without clearing files", async () => {
  vi.useFakeTimers();
  const h = harness();
  (
    await h.cache.read({ key: key(0), fetch: async () => response() })
  ).file?.release();
  const entered = deferred<void>();
  const gate = deferred<void>();
  const commit = h.index.commit;
  h.index.commit = async (...args) => {
    entered.resolve();
    await gate.promise;
    return commit(...args);
  };
  const writing = h.cache.read({ key: key(1), fetch: async () => response() });
  await entered.promise;
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await writing).file).toBeNull();
  const invalidate = vi.spyOn(h.storage, "invalidate");
  const fetch = vi.fn(async () => response());
  let restored = false;
  const waiting = h.cache
    .read({ key: key(0), fetch }, { cacheOnly: true })
    .then((result) => {
      restored = true;
      return result;
    });
  await vi.advanceTimersByTimeAsync(100);
  expect(restored).toBe(false);
  gate.resolve();
  await vi.advanceTimersByTimeAsync(0);
  const cached = await waiting;
  expect(cached.file).not.toBeNull();
  cached.file?.release();
  const late = await h.cache.read({ key: key(1), fetch }, { cacheOnly: true });
  expect(late.file).not.toBeNull();
  late.file?.release();
  expect(fetch).not.toHaveBeenCalled();
  expect(invalidate).not.toHaveBeenCalled();
  expect(h.entries.size).toBe(2);
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it.each([false, true])(
  "keeps every overlapping late write fenced until completion (second fails=%s)",
  async (fails) => {
    vi.useFakeTimers();
    const h = harness();
    (
      await h.cache.read({ key: key(0), fetch: async () => response() })
    ).file?.release();
    const gates = [deferred<void>(), deferred<void>()];
    const commit = h.storage.commit;
    h.storage.commit = vi.fn(async (...args: Parameters<typeof commit>) => {
      const index = args[0].key === key(1) ? 0 : 1;
      await gates[index].promise;
      if (fails && index === 1) throw new Error("storage unavailable");
      return commit(...args);
    });
    const writing = [1, 2].map((id) =>
      h.cache.read({ key: key(id), fetch: async () => response() }),
    );
    await vi.advanceTimersByTimeAsync(2_000);
    expect(
      (await Promise.all(writing)).every((result) => result.file === null),
    ).toBe(true);
    const fetch = vi.fn(async () => response());
    let restored = false;
    const waiting = h.cache
      .read({ key: key(0), fetch }, { cacheOnly: true })
      .then((result) => {
        restored = true;
        return result;
      });
    gates[0].resolve();
    await vi.advanceTimersByTimeAsync(100);
    expect(restored).toBe(false);
    gates[1].resolve();
    await vi.advanceTimersByTimeAsync(0);
    const result = await waiting;
    expect(Boolean(result.file)).toBe(!fails);
    result.file?.release();
    expect(fetch).not.toHaveBeenCalled();
    h.cache.dispose();
    expect(vi.getTimerCount()).toBe(0);
  },
);

it("does not release a failed clear when an older timed-out write later succeeds", async () => {
  vi.useFakeTimers();
  const h = harness();
  const entered = deferred<void>();
  const gate = deferred<void>();
  const commit = h.storage.commit;
  h.storage.commit = async (...args) => {
    entered.resolve();
    await gate.promise;
    return commit(...args);
  };
  const writing = h.cache.read({ key: key(1), fetch: async () => response() });
  await entered.promise;
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await writing).file).toBeNull();
  vi.spyOn(h.storage, "invalidate").mockRejectedValueOnce(
    new Error("clear unavailable"),
  );
  expect(await h.cache.invalidateScope("alice")).toBe(false);
  gate.resolve();
  await vi.advanceTimersByTimeAsync(0);
  const fetch = vi.fn(async () => response());
  expect(
    (await h.cache.read({ key: key(1), fetch }, { cacheOnly: true })).file,
  ).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("returns a cache-only miss without fetching or committing", async () => {
  const h = harness();
  const fetch = vi.fn(async () => response());
  expect(
    await h.cache.read({ key: key(1), fetch }, { cacheOnly: true }),
  ).toMatchObject({
    file: null,
    updatedAt: 0,
    source: "disk",
  });
  expect(fetch).not.toHaveBeenCalled();
  expect(h.commit).not.toHaveBeenCalled();
  h.cache.dispose();
});

it("restores fresh/stale cache-only files without renewing their age, but rejects expired display", async () => {
  vi.useFakeTimers();
  const h = harness();
  (
    await h.cache.read({ key: key(1), fetch: async () => response() })
  ).file?.release();
  const validatedAt = h.entries.get(`alice:${key(1)}`)!.validatedAt;
  const fetch = vi.fn(async () => response());
  for (const age of [0, h.cache.limits.freshMs + 1]) {
    vi.setSystemTime(validatedAt + age);
    const result = await h.cache.read(
      { key: key(1), fetch },
      { cacheOnly: true, force: true },
    );
    expect(result.file).not.toBeNull();
    expect(result.updatedAt).toBe(validatedAt);
    result.file?.release();
  }
  vi.setSystemTime(validatedAt + h.cache.limits.displayMs);
  expect(
    (await h.cache.read({ key: key(1), fetch }, { cacheOnly: true })).file,
  ).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
  expect(h.entries.get(`alice:${key(1)}`)!.validatedAt).toBe(validatedAt);
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("does not make a cache-only consumer wait for a same-key network flight", async () => {
  const h = harness();
  const entered = deferred<void>();
  const gate = deferred<ReturnType<typeof response>>();
  const fetch = vi.fn(() => {
    entered.resolve();
    return gate.promise;
  });
  const normal = h.cache.read({ key: key(1), fetch });
  await entered.promise;
  expect(
    (await h.cache.read({ key: key(1), fetch }, { cacheOnly: true })).file,
  ).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(1);
  gate.resolve(response());
  expect((await normal).file).not.toBeNull();
  (await normal).file?.release();
  h.cache.dispose();
});

it("does not let a cache-only flight suppress a normal same-key fetch", async () => {
  const h = harness();
  h.hold();
  const fetch = vi.fn(async () => response());
  const cached = h.cache.read({ key: key(1), fetch }, { cacheOnly: true });
  await h.readEntered.promise;
  const normal = h.cache.read({ key: key(1), fetch });
  h.release();
  expect((await cached).file).toBeNull();
  const result = await normal;
  expect(result.file).not.toBeNull();
  result.file?.release();
  expect(fetch).toHaveBeenCalledTimes(1);
  h.cache.dispose();
});

it("cancels both same-key modes on denial without fetching or returning late bytes", async () => {
  const h = harness();
  (
    await h.cache.read({ key: key(1), fetch: async () => response() })
  ).file?.release();
  h.hold();
  const fetch = vi.fn(async () => response());
  const pending = [false, true].map((cacheOnly) =>
    h.cache.read({ key: key(1), fetch }, { cacheOnly }).catch((error) => error),
  );
  await h.readEntered.promise;
  const invalidated = h.cache.invalidateScope("alice", "forbidden", key(1));
  expect(await Promise.all(pending)).toEqual([
    expect.objectContaining({ code: "forbidden" }),
    expect.objectContaining({ code: "forbidden" }),
  ]);
  h.release();
  await invalidated;
  expect(fetch).not.toHaveBeenCalled();
  h.cache.dispose();
});

it("fences cache-only storage reads across an A to B to A scope change", async () => {
  const h = harness();
  (
    await h.cache.read({ key: key(1), fetch: async () => response() })
  ).file?.release();
  h.hold();
  const fetch = vi.fn(async () => response());
  const pending = h.cache
    .read({ key: key(1), fetch }, { cacheOnly: true })
    .catch((error) => error);
  await h.readEntered.promise;
  h.cache.setScope("bob");
  h.cache.setScope("alice");
  expect(await pending).toMatchObject({ code: "obsolete" });
  h.release();
  expect(fetch).not.toHaveBeenCalled();
  h.cache.dispose();
});

it("restores all thirteen queued covers from a serial disk owner without network fallback", async () => {
  vi.useFakeTimers();
  const h = harness();
  for (let index = 0; index < 13; index++)
    (
      await h.cache.read({ key: key(index), fetch: async () => response() })
    ).file?.release();
  h.hold();
  const fetch = vi.fn(async () => response());
  const pending = Promise.all(
    Array.from({ length: 13 }, (_, index) =>
      h.cache.read({ key: key(index), fetch }),
    ),
  );
  await h.readEntered.promise;
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).not.toHaveBeenCalled();
  h.release();
  const restored = await pending;
  expect(
    restored.every(
      (result) => result.source === "disk" && result.file !== null,
    ),
  ).toBe(true);
  expect(fetch).not.toHaveBeenCalled();
  for (const result of restored) result.file?.release();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("waits for a no-store cover withdrawal before restoring and persisting unrelated covers", async () => {
  vi.useFakeTimers();
  const h = harness();
  for (const index of [0, 1])
    (
      await h.cache.read({ key: key(index), fetch: async () => response() })
    ).file?.release();
  const entered = deferred<void>();
  const gate = deferred<void>();
  const invalidate = h.index.invalidate;
  h.index.invalidate = async (...args) => {
    entered.resolve();
    await gate.promise;
    return invalidate(...args);
  };
  const noStore = h.cache.read(
    { key: key(0), fetch: async () => ({ ...response(), cacheable: false }) },
    { force: true },
  );
  await entered.promise;
  const fetch = vi.fn(async () => response());
  const others = Promise.all(
    [1, 2, 3].map((index) => h.cache.read({ key: key(index), fetch })),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).not.toHaveBeenCalled();
  gate.resolve();
  expect((await noStore).file).toBeNull();
  const restored = await others;
  expect(restored.every((result) => result.file !== null)).toBe(true);
  expect(restored[0].source).toBe("disk");
  for (const result of restored) result.file?.release();
  expect(h.entries.has(`alice:${key(0)}`)).toBe(false);
  expect(h.entries.size).toBe(3);
  h.cache.dispose();
  const restarted = new MediaReadCache(h.storage);
  restarted.setScope("alice");
  const offlineFetch = vi.fn(async () => response());
  for (const index of [1, 2, 3]) {
    const result = await restarted.read({
      key: key(index),
      fetch: offlineFetch,
    });
    expect(result.source).toBe("disk");
    expect(result.file).not.toBeNull();
    result.file?.release();
  }
  expect(offlineFetch).not.toHaveBeenCalled();
  restarted.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("persists an unrelated in-flight download after a no-store withdrawal without refetching", async () => {
  vi.useFakeTimers();
  const h = harness();
  const fetchEntered = deferred<void>();
  const fetched = deferred<ReturnType<typeof response>>();
  const downloaded = h.cache.read({
    key: key(1),
    fetch: () => {
      fetchEntered.resolve();
      return fetched.promise;
    },
  });
  const outcome = downloaded.then(
    (result) => ({ result }),
    (error: unknown) => ({ error }),
  );
  await fetchEntered.promise;
  const entered = deferred<void>();
  const gate = deferred<void>();
  const invalidate = h.index.invalidate;
  h.index.invalidate = async (...args) => {
    entered.resolve();
    await gate.promise;
    return invalidate(...args);
  };
  const noStore = h.cache.read({
    key: key(0),
    fetch: async () => ({ ...response(), cacheable: false }),
  });
  await entered.promise;
  let settled = false;
  void outcome.then(() => {
    settled = true;
  });
  fetched.resolve(response());
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toBe(false);
  gate.resolve();
  await noStore;
  const completed = await outcome;
  expect(completed).toMatchObject({ result: { source: "network" } });
  if (!("result" in completed)) throw new Error("Download did not complete");
  expect(completed.result.file).not.toBeNull();
  completed.result.file?.release();
  expect(h.entries.has(`alice:${key(0)}`)).toBe(false);
  expect(h.entries.has(`alice:${key(1)}`)).toBe(true);
  const fetch = vi.fn(async () => response());
  const restored = await h.cache.read({ key: key(1), fetch });
  expect(restored.source).toBe("disk");
  expect(fetch).not.toHaveBeenCalled();
  restored.file?.release();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("keeps a timed-out no-store withdrawal quarantined after its late completion", async () => {
  vi.useFakeTimers();
  const h = harness();
  (
    await h.cache.read({ key: key(0), fetch: async () => response() })
  ).file?.release();
  const entered = deferred<void>();
  const gate = deferred<void>();
  const invalidate = h.index.invalidate;
  h.index.invalidate = async (...args) => {
    entered.resolve();
    await gate.promise;
    return invalidate(...args);
  };
  const noStore = h.cache.read(
    { key: key(0), fetch: async () => ({ ...response(), cacheable: false }) },
    { force: true },
  );
  await entered.promise;
  const other = h.cache.read({ key: key(1), fetch: async () => response() });
  await vi.advanceTimersByTimeAsync(2_000);
  expect((await noStore).file).toBeNull();
  expect((await other).file).toBeNull();
  expect(h.entries.has(`alice:${key(0)}`)).toBe(true);
  gate.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.entries.has(`alice:${key(0)}`)).toBe(false);
  expect(
    (await h.cache.read({ key: key(1), fetch: async () => response() })).file,
  ).toBeNull();
  expect(await h.cache.invalidateScope("alice")).toBe(true);
  const recovered = await h.cache.read({
    key: key(1),
    fetch: async () => response(),
  });
  expect(recovered.file).not.toBeNull();
  recovered.file?.release();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("releases only the settled write's quarantine after an overlapping no-store key clear succeeds", async () => {
  vi.useFakeTimers();
  const h = harness();
  const fetchEntered = deferred<void>();
  const fetched = deferred<ReturnType<typeof response>>();
  const noStore = h.cache.read({
    key: key(0),
    fetch: () => {
      fetchEntered.resolve();
      return fetched.promise;
    },
  });
  await fetchEntered.promise;
  const writeEntered = deferred<void>();
  const writeGate = deferred<void>();
  const commit = h.index.commit;
  h.index.commit = async (...args) => {
    writeEntered.resolve();
    await writeGate.promise;
    return commit(...args);
  };
  const writing = h.cache.read({ key: key(1), fetch: async () => response() });
  await writeEntered.promise;
  await vi.advanceTimersByTimeAsync(250);
  fetched.resolve({ ...response(), cacheable: false });
  await vi.advanceTimersByTimeAsync(1_750);
  expect((await writing).file).toBeNull();
  writeGate.resolve();
  expect((await noStore).file).toBeNull();
  expect(h.entries.has(`alice:${key(1)}`)).toBe(true);
  const fetch = vi.fn(async () => response());
  const retained = await h.cache.read({ key: key(1), fetch });
  expect(retained.file).not.toBeNull();
  retained.file?.release();
  expect(fetch).not.toHaveBeenCalled();
  expect(h.commit).toHaveBeenCalledOnce();
  expect(await h.cache.invalidateScope("alice")).toBe(true);
  expect(h.entries.size).toBe(0);
  const recovered = await h.cache.read({ key: key(1), fetch });
  expect(recovered.file).not.toBeNull();
  recovered.file?.release();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("waits for overlapping no-store clears and retains quarantine if the later clear fails", async () => {
  vi.useFakeTimers();
  const h = harness();
  const fetched = [
    deferred<ReturnType<typeof response>>(),
    deferred<ReturnType<typeof response>>(),
  ];
  const entered = [deferred<void>(), deferred<void>()];
  const reads = fetched.map((value, index) =>
    h.cache.read({
      key: key(index),
      fetch: () => {
        entered[index].resolve();
        return value.promise;
      },
    }),
  );
  await Promise.all(entered.map((value) => value.promise));
  const firstClear = deferred<void>();
  const firstGate = deferred<void>();
  const secondClear = deferred<void>();
  const secondGate = deferred<void>();
  const invalidate = h.index.invalidate;
  h.index.invalidate = vi
    .fn()
    .mockImplementationOnce(async (...args: Parameters<typeof invalidate>) => {
      firstClear.resolve();
      await firstGate.promise;
      return invalidate(...args);
    })
    .mockImplementationOnce(async () => {
      secondClear.resolve();
      await secondGate.promise;
      throw new Error("storage unavailable");
    })
    .mockImplementation(invalidate);
  fetched[0].resolve({ ...response(), cacheable: false });
  await firstClear.promise;
  fetched[1].resolve({ ...response(), cacheable: false });
  await vi.advanceTimersByTimeAsync(0);
  const fetch = vi.fn(async () => response());
  const other = h.cache.read({ key: key(2), fetch });
  firstGate.resolve();
  await secondClear.promise;
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).not.toHaveBeenCalled();
  secondGate.resolve();
  expect((await other).file).toBeNull();
  expect(
    (await Promise.all(reads)).every((result) => result.file === null),
  ).toBe(true);
  expect((await h.cache.read({ key: key(2), fetch })).file).toBeNull();
  expect(await h.cache.invalidateScope("alice")).toBe(true);
  const recovered = await h.cache.read({ key: key(2), fetch });
  expect(recovered.file).not.toBeNull();
  recovered.file?.release();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("retires a download waiting for no-store clearing on account ABA without late writes", async () => {
  vi.useFakeTimers();
  const h = harness();
  const fetchEntered = deferred<void>();
  const fetched = deferred<ReturnType<typeof response>>();
  const downloaded = h.cache.read({
    key: key(1),
    fetch: () => {
      fetchEntered.resolve();
      return fetched.promise;
    },
  });
  await fetchEntered.promise;
  const entered = deferred<void>();
  const gate = deferred<void>();
  const invalidate = h.index.invalidate;
  h.index.invalidate = async (...args) => {
    entered.resolve();
    await gate.promise;
    return invalidate(...args);
  };
  const noStore = h.cache.read({
    key: key(0),
    fetch: async () => ({ ...response(), cacheable: false }),
  });
  const finished = Promise.allSettled([downloaded, noStore]);
  await entered.promise;
  fetched.resolve(response());
  await vi.advanceTimersByTimeAsync(0);
  h.cache.setScope("bob");
  h.cache.setScope("alice");
  expect(
    (await finished).every(
      (result) =>
        result.status === "rejected" && result.reason.code === "obsolete",
    ),
  ).toBe(true);
  gate.resolve();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.commit).not.toHaveBeenCalled();
  expect(h.entries.size).toBe(0);
  const current = await h.cache.read({
    key: key(1),
    fetch: async () => response(),
  });
  expect(current.file).not.toBeNull();
  current.file?.release();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("does not let no-store completion release an overlapping failed whole-scope clear", async () => {
  vi.useFakeTimers();
  const h = harness();
  const firstEntered = deferred<void>();
  const firstGate = deferred<void>();
  const secondEntered = deferred<void>();
  const secondGate = deferred<void>();
  const invalidate = h.index.invalidate;
  h.index.invalidate = vi
    .fn()
    .mockImplementationOnce(async (...args: Parameters<typeof invalidate>) => {
      firstEntered.resolve();
      await firstGate.promise;
      return invalidate(...args);
    })
    .mockImplementationOnce(async () => {
      secondEntered.resolve();
      await secondGate.promise;
      throw new Error("storage unavailable");
    })
    .mockImplementation(invalidate);
  const noStore = h.cache.read({
    key: key(0),
    fetch: async () => ({ ...response(), cacheable: false }),
  });
  const retired = noStore.catch((error: unknown) => error);
  await firstEntered.promise;
  const clearing = h.cache.invalidateScope("alice");
  expect(await retired).toMatchObject({ code: "obsolete" });
  const fetch = vi.fn(async () => response());
  const other = h.cache.read({ key: key(1), fetch });
  firstGate.resolve();
  await secondEntered.promise;
  await vi.advanceTimersByTimeAsync(0);
  expect(fetch).not.toHaveBeenCalled();
  secondGate.resolve();
  expect(await clearing).toBe(false);
  expect((await other).file).toBeNull();
  expect((await h.cache.read({ key: key(1), fetch })).file).toBeNull();
  expect(await h.cache.invalidateScope("alice")).toBe(true);
  const recovered = await h.cache.read({ key: key(1), fetch });
  expect(recovered.file).not.toBeNull();
  recovered.file?.release();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("bounds each no-store image wait across a stalled serial clear queue", async () => {
  vi.useFakeTimers();
  const h = harness();
  const entered = [deferred<void>(), deferred<void>()];
  const fetched = [
    deferred<ReturnType<typeof response>>(),
    deferred<ReturnType<typeof response>>(),
  ];
  const reads = fetched.map((value, index) =>
    h.cache.read({
      key: key(index),
      fetch: () => {
        entered[index].resolve();
        return value.promise;
      },
    }),
  );
  await Promise.all(entered.map((value) => value.promise));
  const gate = deferred<void>();
  const invalidate = h.index.invalidate;
  h.index.invalidate = async (...args) => {
    await gate.promise;
    return invalidate(...args);
  };
  let completed = false;
  const results = Promise.all(reads).then((values) => {
    completed = true;
    return values;
  });
  for (const value of fetched)
    value.resolve({ ...response(), cacheable: false });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(completed).toBe(true);
  expect((await results).every((value) => value.file === null)).toBe(true);
  gate.resolve();
  await vi.advanceTimersByTimeAsync(0);
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it.each(Array.from({ length: 16 }, (_, index) => index))(
  "admits unrelated storage across a no-store response at microtask offset %i",
  async (offset) => {
    const h = harness();
    (
      await h.cache.read({ key: key(1), fetch: async () => response() })
    ).file?.release();
    const entered = deferred<void>();
    const fetched = deferred<ReturnType<typeof response>>();
    const noStore = h.cache.read({
      key: key(0),
      fetch: () => {
        entered.resolve();
        return fetched.promise;
      },
    });
    await entered.promise;
    const others = Promise.all(
      [1, 2, 3].map(async (index) => {
        const resource = { key: key(index), fetch: async () => response() };
        try {
          return await h.cache.read(resource);
        } catch (error) {
          expect(error).toMatchObject({ code: "obsolete" });
          return h.cache.read(resource);
        }
      }),
    );
    for (let turn = 0; turn < offset; turn++) await Promise.resolve();
    fetched.resolve({ ...response(), cacheable: false });
    expect((await noStore).file).toBeNull();
    const results = await others;
    expect(results.every((result) => result.file !== null)).toBe(true);
    for (const result of results) result.file?.release();
    h.cache.dispose();
  },
);

it("waits to persist a downloaded cover while another twelve covers queue their initial reads", async () => {
  vi.useFakeTimers();
  const h = harness();
  const fetchEntered = deferred<void>();
  const fetched = deferred<ReturnType<typeof response>>();
  const first = h.cache.read({
    key: key(0),
    fetch: () => {
      fetchEntered.resolve();
      return fetched.promise;
    },
  });
  await fetchEntered.promise;
  h.hold();
  const others = Array.from({ length: 12 }, (_, index) =>
    h.cache.read({ key: key(index + 1), fetch: async () => response() }),
  );
  await h.readEntered.promise;
  let settled = false;
  void first.then(() => {
    settled = true;
  });
  fetched.resolve(response());
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toBe(false);
  expect(h.commit).not.toHaveBeenCalled();
  h.release();
  const completed = await Promise.all([first, ...others]);
  expect(completed.every((result) => result.file !== null)).toBe(true);
  expect(h.entries.size).toBe(13);
  for (const result of completed) result.file?.release();
  const later = await h.cache.read({
    key: key(40),
    fetch: async () => response(),
  });
  expect(later.file).not.toBeNull();
  later.file?.release();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("drops an expired queued commit without quarantining storage or writing after recovery", async () => {
  vi.useFakeTimers();
  const h = harness();
  const fetchEntered = deferred<void>();
  const fetched = deferred<ReturnType<typeof response>>();
  const first = h.cache.read({
    key: key(0),
    fetch: () => {
      fetchEntered.resolve();
      return fetched.promise;
    },
  });
  await fetchEntered.promise;
  h.hold();
  const others = Array.from({ length: 8 }, (_, index) =>
    h.cache.read({ key: key(index + 1), fetch: async () => response() }),
  );
  await h.readEntered.promise;
  fetched.resolve(response());
  await vi.advanceTimersByTimeAsync(2_000);
  const completed = await Promise.all([first, ...others]);
  expect(completed.every((result) => result.file === null)).toBe(true);
  expect(h.commit).not.toHaveBeenCalled();
  h.release();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.commit).not.toHaveBeenCalled();
  expect(h.entries.size).toBe(0);
  const recovered = await h.cache.read({
    key: key(40),
    fetch: async () => response(),
  });
  expect(recovered.file).not.toBeNull();
  recovered.file?.release();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

it("removes queued reads and a queued write on account ABA before native work can start", async () => {
  vi.useFakeTimers();
  const h = harness();
  const fetchEntered = deferred<void>();
  const fetched = deferred<ReturnType<typeof response>>();
  const first = h.cache.read({
    key: key(0),
    fetch: () => {
      fetchEntered.resolve();
      return fetched.promise;
    },
  });
  await fetchEntered.promise;
  h.hold();
  const others = Array.from({ length: 12 }, (_, index) =>
    h.cache.read({ key: key(index + 1), fetch: async () => response() }),
  );
  const finished = Promise.allSettled([first, ...others]);
  await h.readEntered.promise;
  fetched.resolve(response());
  await vi.advanceTimersByTimeAsync(0);
  expect(h.read).toHaveBeenCalledTimes(9);
  expect(h.commit).not.toHaveBeenCalled();
  h.cache.setScope("bob");
  h.cache.setScope("alice");
  const outcomes = await finished;
  expect(
    outcomes.every(
      (result) =>
        result.status === "rejected" && result.reason.code === "obsolete",
    ),
  ).toBe(true);
  h.release();
  await vi.advanceTimersByTimeAsync(0);
  expect(h.read).toHaveBeenCalledTimes(9);
  expect(h.commit).not.toHaveBeenCalled();
  // Seven calls had already entered file storage's own queue. Cancelling the
  // outer admission alone must not let those old reads reach the native index.
  expect(
    vi.mocked(h.index.read).mock.calls.map(([, resourceKey]) => resourceKey),
  ).toEqual([key(0), key(1)]);
  const current = await h.cache.read({
    key: key(40),
    fetch: async () => response(),
  });
  expect(current.file).not.toBeNull();
  current.file?.release();
  h.cache.dispose();
  expect(vi.getTimerCount()).toBe(0);
});
