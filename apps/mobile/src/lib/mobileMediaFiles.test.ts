import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMobileMediaFiles } from "./mobileMediaFiles";
import {
  MEDIA_CACHE_LIMITS,
  PAGE_IMAGE_CACHE_LIMITS,
  createFileMediaStorage,
  MediaReadCache,
  type MediaEntry,
  type MediaIndex,
  type MediaReadResult,
} from "@noquitlingo/shared/client-cache";

const fixture = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  close: vi.fn(),
  write: vi.fn(),
  read: vi.fn(),
  move: vi.fn(),
  remove: vi.fn(),
  info: vi.fn(),
  legacyInfo: vi.fn(),
  sequence: 1,
}));
const root = "file:///documents/client-content/client-media/files/";
vi.mock("expo-crypto", () => ({
  randomUUID: () => (fixture.sequence++).toString(16).padStart(32, "0"),
}));
vi.mock("expo-file-system", () => ({
  FileMode: { WriteOnly: 1, ReadOnly: 2 },
  File: class {
    constructor(private uri: string) {}
    info() {
      return fixture.info(this.uri);
    }
    create() {
      if (fixture.files.has(this.uri)) throw new Error("Exists");
      fixture.files.set(this.uri, new Uint8Array());
    }
    open() {
      let offset = 0;
      const uri = this.uri;
      return {
        get size() {
          return fixture.files.get(uri)!.length;
        },
        close: fixture.close,
        readBytes: (length: number) => {
          fixture.read(length);
          const value = fixture.files
            .get(this.uri)!
            .slice(offset, offset + length);
          offset += value.length;
          return value;
        },
        writeBytes: (bytes: Uint8Array) => {
          fixture.write(bytes);
          const old = fixture.files.get(this.uri)!;
          const result = new Uint8Array(old.length + bytes.length);
          result.set(old);
          result.set(bytes, old.length);
          fixture.files.set(this.uri, result);
        },
      };
    }
  },
}));
vi.mock("expo-file-system/legacy", () => ({
  documentDirectory: "file:///documents/",
  makeDirectoryAsync: vi.fn(async () => undefined),
  moveAsync: (...args: unknown[]) => fixture.move(...args),
  deleteAsync: (...args: unknown[]) => fixture.remove(...args),
  readDirectoryAsync: async (directory: string) =>
    [...fixture.files.keys()]
      .filter((key) => key.startsWith(directory))
      .map((key) => key.slice(directory.length)),
  getInfoAsync: (uri: string) => fixture.legacyInfo(uri),
}));
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
beforeEach(() => {
  fixture.files.clear();
  fixture.sequence = 1;
  fixture.write.mockReset();
  fixture.read.mockReset();
  fixture.close.mockClear();
  const info = (uri: string) =>
    fixture.files.has(uri)
      ? { exists: true, size: fixture.files.get(uri)!.length }
      : { exists: false };
  fixture.info.mockReset().mockImplementation(info);
  fixture.legacyInfo.mockReset().mockImplementation(async (uri: string) => ({
    ...info(uri),
    isDirectory: false,
  }));
  fixture.move
    .mockReset()
    .mockImplementation(async ({ from, to }: { from: string; to: string }) => {
      fixture.files.set(to, fixture.files.get(from)!);
      fixture.files.delete(from);
    });
  fixture.remove.mockReset().mockImplementation(async (uri: string) => {
    fixture.files.delete(uri);
  });
});
afterEach(() => vi.useRealTimers());

it("writes complete native bytes, closes the handle and atomically publishes the final URI", async () => {
  const files = await createMobileMediaFiles();
  const id = await files.publish(png, "image/png");
  expect(fixture.files.get(`${root}${id}`)).toEqual(png);
  expect(fixture.close).toHaveBeenCalledOnce();
  expect(fixture.move).toHaveBeenCalledWith({
    from: `${root}${id}.tmp`,
    to: `${root}${id}`,
  });
  expect(await files.open(id)).toMatchObject({
    uri: `${root}${id}`,
    bytes: png.byteLength,
  });
  expect(await files.list()).toEqual([id]);
  await files.remove(id);
  expect(await files.open(id)).toBeNull();
  expect(fixture.legacyInfo).not.toHaveBeenCalled();
});

it("preserves legacy directory misses and metadata errors when the synchronous API rejects", async () => {
  const files = await createMobileMediaFiles();
  const id = `${"f".repeat(32)}.image`;
  fixture.info.mockImplementation(() => {
    throw new Error("native metadata rejected");
  });
  fixture.legacyInfo.mockResolvedValueOnce({
    exists: true,
    isDirectory: true,
    size: 0,
  });
  expect(await files.open(id)).toBeNull();
  const denied = new Error("native read unavailable");
  fixture.legacyInfo.mockRejectedValueOnce(denied);
  await expect(files.open(id)).rejects.toBe(denied);
});

it("never reaches native file APIs for unowned paths and never removes explicit downloads", async () => {
  const files = await createMobileMediaFiles();
  fixture.files.set(`${root}download.mp3`, png);
  for (const id of [
    "../secret",
    "file:///documents/book.epub",
    "download.mp3",
  ]) {
    await expect(files.open(id)).rejects.toThrow("Media cache unavailable");
    await expect(files.matches(id, png)).rejects.toThrow(
      "Media cache unavailable",
    );
    await expect(files.remove(id)).rejects.toThrow("Media cache unavailable");
  }
  expect(fixture.remove).not.toHaveBeenCalled();
  expect(await files.list()).toEqual([]);
  expect(fixture.files.has(`${root}download.mp3`)).toBe(true);
});

it("keeps full-page files in a distinct root and never spends or clears cover ownership", async () => {
  vi.useFakeTimers();
  const covers = await createMobileMediaFiles();
  const pages = await createMobileMediaFiles("pages");
  const coverId = await covers.publish(png, "image/png");
  const page = new Uint8Array(MEDIA_CACHE_LIMITS.maxEntryBytes + 1);
  page.set(png);
  await expect(covers.publish(page, "image/png")).rejects.toThrow();
  const pending = pages.publish(page, "image/png");
  await vi.runAllTimersAsync();
  const pageId = await pending;
  expect((await pages.open(pageId))?.uri).toBe(
    `file:///documents/client-content/client-page-images/files/${pageId}`,
  );
  expect(await covers.open(pageId)).toBeNull();
  expect(await pages.open(coverId)).toBeNull();
  await pages.remove(pageId);
  expect(await covers.list()).toEqual([coverId]);
  expect((await covers.open(coverId))?.bytes).toBe(png.byteLength);
});

it("closes and removes partial files when native writing fails", async () => {
  const files = await createMobileMediaFiles();
  fixture.write.mockImplementation(() => {
    throw new Error("private write failure");
  });
  await expect(files.publish(png, "image/png")).rejects.toThrow();
  expect(fixture.close).toHaveBeenCalledOnce();
  expect(fixture.move).not.toHaveBeenCalled();
  expect(fixture.files.size).toBe(0);
});

it("yields between bounded byte writes before publication", async () => {
  vi.useFakeTimers();
  const files = await createMobileMediaFiles();
  const bytes = new Uint8Array(512 * 1024 + 1);
  bytes.set(png);
  const pending = files.publish(bytes, "image/png");
  expect(fixture.write).toHaveBeenCalledOnce();
  expect(fixture.move).not.toHaveBeenCalled();
  await vi.runAllTimersAsync();
  const id = await pending;
  expect(fixture.write).toHaveBeenCalledTimes(3);
  expect(fixture.files.get(`${root}${id}`)).toEqual(bytes);
});

it("compares in bounded yielding chunks and closes handles on mismatch or read failure", async () => {
  vi.useFakeTimers();
  const files = await createMobileMediaFiles();
  const bytes = new Uint8Array(512 * 1024 + 1);
  bytes.set(png);
  const publishing = files.publish(bytes, "image/png");
  await vi.runAllTimersAsync();
  const id = await publishing;
  fixture.close.mockClear();
  const matching = files.matches(id, bytes);
  await Promise.resolve();
  expect(fixture.read).toHaveBeenCalledOnce();
  expect(fixture.close).not.toHaveBeenCalled();
  await vi.runAllTimersAsync();
  expect(await matching).toBe(true);
  expect(fixture.read.mock.calls.map(([length]) => length)).toEqual([
    256 * 1024,
    256 * 1024,
    1,
  ]);
  expect(fixture.close).toHaveBeenCalledOnce();
  const different = new Uint8Array(bytes);
  different[0] = 0;
  expect(await files.matches(id, different)).toBe(false);
  expect(fixture.close).toHaveBeenCalledTimes(2);
  fixture.read.mockImplementationOnce(() => {
    throw new Error("native file reclaimed");
  });
  expect(await files.matches(id, bytes)).toBe(false);
  expect(fixture.close).toHaveBeenCalledTimes(3);
  fixture.files.delete(`${root}${id}`);
  expect(await files.matches(id, bytes)).toBe(false);
});

it.each(["covers", "pages"] as const)(
  "renews unchanged %s without replacing a visible URI or deleting its held file",
  async (kind) => {
    let entry: MediaEntry | null = null;
    const index: MediaIndex = {
      read: async () => ({ generation: 0, entry }),
      commit: async (value) => {
        entry = value;
        return "stored";
      },
      invalidate: async () => {
        entry = null;
      },
      references: async () => (entry ? [entry.fileId] : []),
      usage: async () => ({ entries: entry ? 1 : 0, bytes: entry?.bytes ?? 0 }),
    };
    const files = await createMobileMediaFiles(kind);
    const limits =
      kind === "covers" ? MEDIA_CACHE_LIMITS : PAGE_IMAGE_CACHE_LIMITS;
    const storage = createFileMediaStorage(index, files, { limits });
    let now = Date.now();
    const cache = new MediaReadCache(storage, () => now, limits);
    cache.setScope("alice");
    const key = "a".repeat(64);
    const modified = {
      status: "modified" as const,
      cacheable: true,
      mime: "image/png" as const,
      bytes: png,
    };
    const held = await cache.read({ key, fetch: async () => modified });
    try {
      for (const status of ["modified", "not-modified"] as const) {
        now += limits.freshMs + 1;
        const cached: MediaReadResult[] = [];
        const result = await cache.read(
          {
            key,
            fetch: async () =>
              status === "modified" ? modified : { status, cacheable: true },
          },
          { onCached: (value) => cached.push(value) },
        );
        try {
          expect(cached).toHaveLength(1);
          expect(cached[0].file?.uri).toBe(held.file?.uri);
          expect(result.file?.uri).toBe(held.file?.uri);
          expect(result.updatedAt).toBe(now);
          expect(fixture.files.has(held.file!.uri)).toBe(true);
          expect(await files.list()).toHaveLength(1);
        } finally {
          for (const value of cached) value.file?.release();
          result.file?.release();
        }
      }
    } finally {
      held.file?.release();
      cache.dispose();
    }
  },
);
