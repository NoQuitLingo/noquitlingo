import React from "react";
import { createHash, webcrypto } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  act,
  cleanupAsync,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  MediaReadCache,
  PAGE_IMAGE_CACHE_LIMITS,
  createFileMediaStorage,
  createSqliteMediaIndex,
  pageImageRetentionKey,
  type CacheSqlDatabase,
  type MediaEntry,
  type MediaStorage,
} from "@noquitlingo/shared/client-cache";
import { CachedPageImage } from "./CachedPageImage";
import { prefetchMobilePageImage } from "../lib/prefetchMobilePageImage";
import { createMobileMediaFiles } from "../lib/mobileMediaFiles";
import { createMobileImageResource } from "../lib/mobileImageResource";

const fixture = vi.hoisted(() => ({
  fetch: vi.fn(),
  hash: vi.fn(),
  digest: vi.fn<typeof import("expo-crypto").digest>(),
  documentDirectory: "",
  writes: vi.fn(),
  closes: vi.fn(),
}));
vi.mock("expo-crypto", async () => {
  const { createHash } = await import("node:crypto");
  return {
    CryptoDigestAlgorithm: { SHA256: "SHA-256" },
    digest: fixture.digest,
    randomUUID: () => crypto.randomUUID(),
    digestStringAsync: async (_algorithm: string, value: string) => {
      fixture.hash(value);
      return createHash("sha256").update(value).digest("hex");
    },
  };
});
// Only the Expo native seam is substituted. Publication/indexing/cache owners
// below run unchanged against actual temporary files and an actual SQLite DB.
vi.mock("expo-file-system", async () => {
  const fs = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  return {
    FileMode: { ReadOnly: "r", WriteOnly: "w" },
    File: class {
      constructor(private uri: string) {}
      create() {
        fs.writeFileSync(fileURLToPath(this.uri), new Uint8Array(), {
          flag: "wx",
        });
      }
      open(mode: string) {
        const fd = fs.openSync(fileURLToPath(this.uri), mode);
        return {
          get size() {
            return fs.fstatSync(fd).size;
          },
          readBytes(length: number) {
            const bytes = new Uint8Array(length);
            return bytes.subarray(0, fs.readSync(fd, bytes));
          },
          writeBytes(bytes: Uint8Array) {
            fixture.writes(bytes.slice());
            fs.writeSync(fd, bytes);
          },
          close() {
            fs.closeSync(fd);
            fixture.closes();
          },
        };
      }
    },
  };
});
vi.mock("expo-file-system/legacy", async () => {
  const fs = await import("node:fs/promises");
  const { fileURLToPath } = await import("node:url");
  return {
    get documentDirectory() {
      return fixture.documentDirectory;
    },
    makeDirectoryAsync: (uri: string) =>
      fs.mkdir(fileURLToPath(uri), { recursive: true }),
    moveAsync: ({ from, to }: { from: string; to: string }) =>
      fs.rename(fileURLToPath(from), fileURLToPath(to)),
    deleteAsync: (uri: string) => fs.rm(fileURLToPath(uri), { force: true }),
    readDirectoryAsync: (uri: string) => fs.readdir(fileURLToPath(uri)),
    getInfoAsync: async (uri: string) => {
      try {
        const info = await fs.stat(fileURLToPath(uri));
        return {
          exists: true,
          isDirectory: info.isDirectory(),
          size: info.size,
        };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return { exists: false };
        throw error;
      }
    },
  };
});
vi.mock("@noquitlingo/api", async (load) => ({
  ...(await load<typeof import("@noquitlingo/api")>()),
  authService: {
    getBaseUrl: () => "https://backend.test/prefix",
    captureRuntimeGuard: () => {
      const admission = cache.getAdmission();
      return () => cache.getAdmission() === admission;
    },
    authFetch: fixture.fetch,
  },
}));
let cache: MediaReadCache;
vi.mock("../lib/mobileClientCache", () => ({
  getMobilePageImageCache: () => cache,
}));
const revision = `sha256:${"a".repeat(64)}`;
const uri = `https://backend.test/prefix/api/content/asset?${new URLSearchParams(
  {
    source_id: "comic:book:0",
    path: "pages/0",
    document_revision: revision,
    token: "private-token",
  },
)}`;
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
let now: number;
let storage: MediaStorage;
let rows: Map<string, MediaEntry>;
const rowKey = (scope: string, key: string) => JSON.stringify([scope, key]);
const view = () => (
  <CachedPageImage
    testID="page"
    source={{ uri, headers: { Authorization: "Bearer private-token" } }}
  />
);
const reopen = () => {
  cache?.dispose();
  cache = new MediaReadCache(
    storage,
    () => Date.now(),
    PAGE_IMAGE_CACHE_LIMITS,
  );
  cache.setScope("alice");
};
beforeEach(() => {
  now = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => now);
  fixture.fetch
    .mockReset()
    .mockImplementation(
      async () => new Response(png, { headers: { ETag: '"page-v1"' } }),
    );
  fixture.hash.mockClear();
  fixture.digest.mockReset().mockImplementation((algorithm, bytes) => {
    // SDK 57 Android CryptoModule takes TypedArray. ArrayBuffer lacks .buffer.
    if (!(bytes instanceof Uint8Array))
      throw new TypeError("Native binary digest requires a TypedArray");
    return webcrypto.subtle.digest(algorithm, new Uint8Array(bytes));
  });
  fixture.writes.mockClear();
  fixture.closes.mockClear();
  rows = new Map();
  let sequence = 0;
  const generations = new Map<string, number>();
  storage = {
    read: async (scope, key) => {
      const entry = rows.get(rowKey(scope, key)) ?? null;
      return {
        generation: generations.get(scope) ?? 0,
        entry,
        file: entry
          ? {
              uri: `file:///cache/client-page-images/files/${entry.fileId}`,
              bytes: entry.bytes,
              release() {},
            }
          : null,
      };
    },
    commit: async (entry, _bytes, generation) => {
      if (generation !== (generations.get(entry.scope) ?? 0)) return "obsolete";
      rows.set(rowKey(entry.scope, entry.key), {
        ...entry,
        fileId: `${(++sequence).toString(16).padStart(32, "0")}.image`,
      });
      return "stored";
    },
    revalidate: async (entry, generation) => {
      if (generation !== (generations.get(entry.scope) ?? 0)) return "obsolete";
      rows.set(rowKey(entry.scope, entry.key), entry);
      return "stored";
    },
    invalidate: async (scope, key) => {
      generations.set(scope, (generations.get(scope) ?? 0) + 1);
      for (const [id, entry] of rows)
        if (entry.scope === scope && (!key || entry.key === key))
          rows.delete(id);
    },
    usage: async () => ({
      entries: rows.size,
      bytes: [...rows.values()].reduce((sum, row) => sum + row.bytes, 0),
    }),
    repair: async () => {},
  };
  reopen();
});
const nativeCleanup: Array<() => void> = [];
afterEach(async () => {
  await cleanupAsync();
  cache.dispose();
  nativeCleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
  vi.restoreAllMocks();
});

async function persistentPageStorage(filename: string) {
  const database = new DatabaseSync(filename);
  let closed = false;
  const close = () => {
    if (!closed) {
      database.close();
      closed = true;
    }
  };
  nativeCleanup.push(close);
  const connection = {
    async run(sql: string, args: readonly (string | number | null)[] = []) {
      database.prepare(sql).run(...args);
    },
    async all<T>(sql: string, args: readonly (string | number | null)[] = []) {
      return database.prepare(sql).all(...args) as T[];
    },
  };
  let tail: Promise<unknown> = Promise.resolve();
  const driver: CacheSqlDatabase = {
    ...connection,
    transaction<T>(work: Parameters<CacheSqlDatabase["transaction"]>[0]) {
      const pending = tail.then(async () => {
        database.exec("BEGIN IMMEDIATE");
        try {
          const result = await work(connection);
          database.exec("COMMIT");
          return result as T;
        } catch (error) {
          database.exec("ROLLBACK");
          throw error;
        }
      });
      tail = pending.catch(() => undefined);
      return pending;
    },
  };
  const index = await createSqliteMediaIndex(driver, PAGE_IMAGE_CACHE_LIMITS);
  const files = await createMobileMediaFiles("pages");
  const storage = createFileMediaStorage(index, files, {
    limits: PAGE_IMAGE_CACHE_LIMITS,
  });
  await storage.repair(Date.now());
  return { storage, index, files, database, close };
}

it("restores a visited page after owner restart before a held remote response, without a token disk identity", async () => {
  const first = render(view());
  await waitFor(() =>
    expect(screen.getByTestId("page").props.source?.uri).toMatch(/^file:/),
  );
  const saved = screen.getByTestId("page").props.source.uri;
  expect(fixture.fetch.mock.calls[0][0]).not.toContain("private-token");
  expect(JSON.stringify([...rows.values()])).not.toMatch(
    /private-token|https:/,
  );
  expect(fixture.hash.mock.calls[0][0]).not.toContain("private-token");
  await act(async () => first.unmount());
  now += PAGE_IMAGE_CACHE_LIMITS.freshMs + 1;
  reopen();
  let finish!: (response: Response) => void;
  fixture.fetch.mockReset().mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(view());
  await waitFor(() =>
    expect(screen.getByTestId("page").props.source?.uri).toBe(saved),
  );
  await waitFor(() => expect(fixture.fetch).toHaveBeenCalledOnce());
  const image = screen.getByTestId("page");
  expect(image.props.source.headers).toBeUndefined();
  expect(image.props.source.cacheKey).not.toContain("private-token");
  expect(image.props.cachePolicy).toBe("memory");
  await act(async () => finish(new Response(null, { status: 304 })));
  expect(screen.getByTestId("page").props.source.uri).toBe(saved);
});

it("restores the same page without waiting for the direct-image token, while a remote fallback still requires it", async () => {
  const first = render(view());
  await waitFor(() =>
    expect(screen.getByTestId("page").props.source?.uri).toMatch(/^file:/),
  );
  await act(async () => first.unmount());
  reopen();
  fixture.fetch.mockClear();
  const clean = new URL(uri);
  clean.searchParams.delete("token");
  const restored = render(
    <CachedPageImage testID="page" source={{ uri: clean.href }} />,
  );
  await waitFor(() =>
    expect(screen.getByTestId("page").props.source?.uri).toMatch(/^file:/),
  );
  expect(fixture.fetch).not.toHaveBeenCalled();
  await act(async () => restored.unmount());
  await cache.invalidateScope("alice");
  fixture.fetch.mockResolvedValue(new Response(null, { status: 503 }));
  const onError = vi.fn();
  render(
    <CachedPageImage
      testID="page"
      source={{ uri: clean.href }}
      onError={onError}
    />,
  );
  await waitFor(() => expect(onError).toHaveBeenCalledOnce());
  expect(screen.getByTestId("page").props.source).toBeNull();
});

it("does not let a no-store fallback enter Expo memory or disk caches", async () => {
  fixture.fetch.mockResolvedValue(
    new Response(png, { headers: { "Cache-Control": "no-store" } }),
  );
  render(view());
  await waitFor(() =>
    expect(screen.getByTestId("page").props.source?.uri).toBe(uri),
  );
  expect(rows.size).toBe(0);
  expect(screen.getByTestId("page").props.cachePolicy).toBe("none");
  expect(screen.getByTestId("page").props.source.cacheKey).toBeUndefined();
});

it.each([403, 409])(
  "withdraws a cached page after HTTP %s without fallback or an automatic request loop",
  async (status) => {
    const first = render(view());
    await waitFor(() =>
      expect(screen.getByTestId("page").props.source?.uri).toMatch(/^file:/),
    );
    await act(async () => first.unmount());
    now += PAGE_IMAGE_CACHE_LIMITS.freshMs + 1;
    reopen();
    fixture.fetch
      .mockReset()
      .mockResolvedValue(new Response("private backend detail", { status }));
    const onError = vi.fn();
    render(
      <CachedPageImage testID="page" source={{ uri }} onError={onError} />,
    );
    await waitFor(() => expect(onError).toHaveBeenCalledOnce());
    expect(screen.getByTestId("page").props.source).toBeNull();
    await waitFor(() => expect(rows.size).toBe(0));
    expect(fixture.fetch).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith({ error: "page_image_unavailable" });
  },
);

it("coalesces adjacent prefetch with the visible page and retires old-account downloads", async () => {
  let finish!: (response: Response) => void;
  let signal!: AbortSignal;
  fixture.fetch.mockReset().mockImplementation((_url, init) => {
    signal = init.signal;
    return new Promise((resolve) => {
      finish = resolve;
    });
  });
  const prefetch = prefetchMobilePageImage(uri, new AbortController().signal);
  render(view());
  await waitFor(() => expect(fixture.fetch).toHaveBeenCalledOnce());
  const finishOld = finish;
  const oldSignal = signal;
  await act(async () => cache.setScope("bob"));
  expect(oldSignal.aborted).toBe(true);
  await act(async () => finishOld(new Response(png)));
  expect(await prefetch).toBe(false);
  expect([...rows.values()].some((row) => row.scope === "alice")).toBe(false);
  expect(screen.getByTestId("page").props.source?.uri ?? "").not.toMatch(
    /^file:/,
  );
});

it.each(["binary", "offset"])(
  "publishes exact %s direct retained PDF PNG bytes and restores them after closing every storage owner offline",
  async (kind) => {
    const directory = mkdtempSync(join(tmpdir(), "noquitlingo-pdf-digest-"));
    nativeCleanup.push(() =>
      rmSync(directory, { recursive: true, force: true }),
    );
    fixture.documentDirectory = `${pathToFileURL(directory).href}/`;
    const filename = join(directory, "page-index.sqlite");
    const firstStorage = await persistentPageStorage(filename);
    storage = firstStorage.storage;
    reopen();
    // A real one-pixel PNG, including non-text binary bytes, not a mocked file URI.
    const raster = new Uint8Array(
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNg+N/wHwAFAQJ/c3nBSAAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    const padded = new Uint8Array([0xa5, ...raster, 0x5a]);
    const body =
      kind === "offset" ? padded.subarray(1, padded.length - 1) : raster;
    const binaryRevision = createHash("sha256").update(raster).digest("hex");
    const pageUri = `https://backend.test/prefix/api/content/asset?${new URLSearchParams(
      {
        source_id: "pdf:book:0",
        path: "pages/1",
        document_revision: revision,
        token: "private-token",
      },
    )}`;
    const retention = {
      kind: "revision",
      key: pageImageRetentionKey(pageUri, "https://backend.test/prefix"),
      revision: binaryRevision,
      etag: `"${binaryRevision}"`,
    };
    fixture.fetch.mockReset().mockImplementation(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(body.subarray(0, 17));
              controller.enqueue(body.subarray(17));
              controller.close();
            },
          }),
          {
            headers: {
              "Content-Type": "image/png",
              "Content-Length": String(raster.byteLength),
              "Cache-Control": "private, max-age=0",
              "X-NoQuitLingo-Local-Retention": "v1",
              "X-NoQuitLingo-Content-Key": retention.key!,
              "X-NoQuitLingo-Content-Revision": binaryRevision,
              ETag: retention.etag,
            },
          },
        ),
    );
    const first = render(
      <CachedPageImage
        testID="page"
        source={{
          uri: pageUri,
          headers: { Authorization: "Bearer private-token" },
        }}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("page").props.source?.uri).toMatch(/^file:/),
    );
    const savedUri = screen.getByTestId("page").props.source.uri as string;
    expect(Array.from(readFileSync(fileURLToPath(savedUri)))).toEqual(
      Array.from(raster),
    );
    expect(fixture.digest).toHaveBeenCalledExactlyOnceWith(
      "SHA-256",
      expect.any(Uint8Array),
    );
    const supplied = fixture.digest.mock.calls[0][1] as Uint8Array;
    expect(Array.from(supplied)).toEqual(Array.from(raster));
    expect(supplied.byteOffset).toBe(0);
    expect(supplied.buffer.byteLength).toBe(raster.byteLength);
    expect(supplied.buffer).not.toBe(body.buffer);
    if (kind === "offset") expect(body.byteOffset).toBe(1);
    expect(fixture.writes).toHaveBeenCalledExactlyOnceWith(raster);
    expect(fixture.closes).toHaveBeenCalledOnce();
    expect(await storage.usage("alice")).toEqual({
      entries: 1,
      bytes: raster.byteLength,
    });
    const saved = firstStorage.database
      .prepare("SELECT * FROM media_entries")
      .all();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      validatedAt: now,
      retainUntil: now,
      etag: retention.etag,
    });
    expect(JSON.parse(saved[0].retention as string)).toEqual(retention);
    expect(JSON.stringify(saved)).not.toMatch(/private-token|https:/);
    expect(fixture.fetch.mock.calls[0][0]).not.toContain("private-token");

    await act(async () => first.unmount());
    cache.dispose();
    firstStorage.close();
    now += PAGE_IMAGE_CACHE_LIMITS.retainMs + 1;
    const secondStorage = await persistentPageStorage(filename);
    storage = secondStorage.storage;
    reopen();
    fixture.fetch.mockReset().mockRejectedValue(new TypeError("offline"));
    fixture.digest.mockClear();
    fixture.writes.mockClear();
    const clean = new URL(pageUri);
    clean.searchParams.delete("token");
    const onError = vi.fn();
    render(
      <CachedPageImage
        testID="page"
        source={{ uri: clean.href }}
        onError={onError}
      />,
    );
    await waitFor(() =>
      expect(screen.getByTestId("page").props.source?.uri).toBe(savedUri),
    );
    await waitFor(() => expect(fixture.fetch).toHaveBeenCalledOnce());
    // Observe settled offline validation through the actual resource/cache owner,
    // not just a visible online fallback or a fabricated successful publication.
    const resource = await createMobileImageResource(
      clean.href,
      "https://backend.test/prefix",
      "pages",
    );
    expect(resource).not.toBeNull();
    const restored = await cache.read(resource!);
    try {
      expect(restored).toMatchObject({
        source: "disk",
        refreshFailed: true,
        updatedAt: saved[0].validatedAt,
      });
      expect(restored.file?.uri).toBe(savedUri);
    } finally {
      restored.file?.release();
    }
    expect(onError).not.toHaveBeenCalled();
    expect(fixture.digest).not.toHaveBeenCalled();
    expect(fixture.writes).not.toHaveBeenCalled();
    expect(Array.from(readFileSync(fileURLToPath(savedUri)))).toEqual(
      Array.from(raster),
    );
    expect(screen.getByTestId("page").props.source.headers).toBeUndefined();
    expect(screen.getByTestId("page").props.cachePolicy).toBe("memory");
    expect(
      secondStorage.database
        .prepare("SELECT validatedAt, retainUntil FROM media_entries")
        .get(),
    ).toEqual({
      validatedAt: saved[0].validatedAt,
      retainUntil: saved[0].retainUntil,
    });
    expect(
      secondStorage.database.prepare("PRAGMA integrity_check").get(),
    ).toEqual({ integrity_check: "ok" });
  },
);
