import { createHash, webcrypto } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createCacheScope,
  type NavigationRequest,
} from "@noquitlingo/shared/client-cache";
import {
  LocalDataRuntime,
  clipAudioIdentity,
  createPodcastClipAudioOwner,
} from "@noquitlingo/shared/local-data";
import { createLocalSqliteFixture } from "../../../../packages/shared/src/localData/testing/sqliteFixture";
import { createMobilePodcastClipAudioStorage } from "./mobilePodcastClipAudio";

const fixture = vi.hoisted(() => ({
  digest: vi.fn<typeof import("expo-crypto").digest>(),
  documentDirectory: "",
  writes: vi.fn<(bytes: Uint8Array) => void>(),
  reads: vi.fn<(length: number) => void>(),
  closes: vi.fn(),
  moves: vi.fn(),
  peaks: vi.fn<(uri: string, bins: number) => Promise<number[]>>(),
}));
vi.mock("../../modules/clip-waveform", () => ({
  default: { peaks: fixture.peaks },
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digest: fixture.digest,
  randomUUID: () => crypto.randomUUID(),
}));
// Import-only expoFileSystemMock deliberately cannot claim I/O succeeded. Supply
// just the native seam here using real files; the adapter/business owners remain real.
vi.mock("expo-file-system", async () => {
  const fs = await import("node:fs");
  const { fileURLToPath } = await import("node:url");
  return {
    FileMode: { ReadOnly: "r", WriteOnly: "w" },
    File: class {
      constructor(private uri: string) {}
      get size() {
        return (
          fs.statSync(fileURLToPath(this.uri), { throwIfNoEntry: false })
            ?.size ?? 0
        );
      }
      async bytes() {
        return new Uint8Array(fs.readFileSync(fileURLToPath(this.uri)));
      }
      write(bytes: Uint8Array) {
        fs.writeFileSync(fileURLToPath(this.uri), bytes);
      }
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
            fixture.reads(length);
            const bytes = new Uint8Array(length);
            return bytes.subarray(0, fs.readSync(fd, bytes));
          },
          writeBytes(bytes: Uint8Array) {
            fixture.writes(bytes);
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
    moveAsync: async ({ from, to }: { from: string; to: string }) => {
      await fs.rename(fileURLToPath(from), fileURLToPath(to));
      fixture.moves({ from, to });
    },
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
const cleanup: Array<() => void> = [];
let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "noquitlingo-clip-digest-"));
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
  fixture.documentDirectory = `${pathToFileURL(directory).href}/`;
  fixture.digest.mockReset().mockImplementation((algorithm, bytes) => {
    // Android SDK 57's TypedArray converter rejects a bare ArrayBuffer.
    if (!(bytes instanceof Uint8Array))
      throw new TypeError("Native binary digest requires a TypedArray");
    return webcrypto.subtle.digest(algorithm, new Uint8Array(bytes));
  });
  fixture.peaks.mockReset();
  fixture.writes.mockReset();
  fixture.reads.mockClear();
  fixture.closes.mockClear();
  fixture.moves.mockClear();
});
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
  vi.restoreAllMocks();
});
const sha256 = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const scope = createCacheScope("https://clip-audio.test", "native-account-a");
const prefix = `${sha256(new TextEncoder().encode(scope))}-`;
const root = () => join(directory, "client-content", "podcast-clips");
// Compare every byte without the assertion library traversing half a million
// numeric properties. This retains exact offset/length coverage under full-suite load.
function expectBinaryBytes(actual: Uint8Array | null, expected: Uint8Array) {
  expect(actual).not.toBeNull();
  expect(actual!.byteLength).toBe(expected.byteLength);
  expect(Buffer.from(actual!).equals(Buffer.from(expected))).toBe(true);
}

it.each(["binary", "offset"])(
  "hashes exact %s bytes as an isolated TypedArray at the native seam",
  async (kind) => {
    const values = [0, 255, 128, 195, 40, 1, 0, 127];
    const bytes =
      kind === "offset"
        ? new Uint8Array([0xa5, ...values, 0x5a]).subarray(1, 1 + values.length)
        : new Uint8Array(values);
    const storage = createMobilePodcastClipAudioStorage();
    expect(await storage.sha256(bytes)).toBe(sha256(new Uint8Array(values)));
    expect(fixture.digest).toHaveBeenCalledExactlyOnceWith(
      "SHA-256",
      expect.any(Uint8Array),
    );
    const supplied = fixture.digest.mock.calls[0][1] as Uint8Array;
    expect(Array.from(supplied)).toEqual(values);
    expect(supplied).not.toBe(bytes);
    expect(supplied.buffer).not.toBe(bytes.buffer);
    expect(supplied.byteOffset).toBe(0);
    expect(supplied.byteLength).toBe(values.length);
    expect(supplied.buffer.byteLength).toBe(values.length);
    if (kind === "offset") expect(bytes.byteOffset).toBe(1);
    expect(fixture.writes).not.toHaveBeenCalled();
  },
);

it("awaits physical digest completion before returning lowercase hex", async () => {
  let finish!: (bytes: ArrayBuffer) => void;
  fixture.digest.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const settled = vi.fn();
  const pending = createMobilePodcastClipAudioStorage()
    .sha256(new Uint8Array([255]))
    .then(settled);
  expect(fixture.digest).toHaveBeenCalledOnce();
  await Promise.resolve();
  expect(settled).not.toHaveBeenCalled();
  finish(new Uint8Array(32).fill(10).buffer);
  await pending;
  expect(settled).toHaveBeenCalledExactlyOnceWith("0a".repeat(32));
});

it("writes and reopens only an offset view's bytes in bounded native file chunks", async () => {
  const padding = new Uint8Array(512 * 1024 + 15).fill(0xa5);
  const bytes = padding.subarray(1, padding.length - 1);
  for (let i = 0; i < bytes.length; i++) bytes[i] = i % 256;
  const key = `${prefix}2-${sha256(bytes)}.m4a`;
  const first = createMobilePodcastClipAudioStorage();
  await first.files.write(key, bytes);
  expect(fixture.writes.mock.calls.map(([chunk]) => chunk.length)).toEqual([
    256 * 1024,
    256 * 1024,
    13,
  ]);
  expect(fixture.closes).toHaveBeenCalledOnce();
  expect(readdirSync(root())).toEqual([key]);
  expectBinaryBytes(readFileSync(join(root(), key)), bytes);
  expect(fixture.moves).toHaveBeenCalledExactlyOnceWith({
    from: expect.stringMatching(/\.m4a\.[a-f0-9-]{36}\.tmp$/),
    to: `${fixture.documentDirectory}client-content/podcast-clips/${key}`,
  });
  const reopened = createMobilePodcastClipAudioStorage();
  expectBinaryBytes(await reopened.files.read(key), bytes);
  expect(fixture.reads.mock.calls.map(([length]) => length)).toEqual([
    256 * 1024,
    256 * 1024,
    13,
  ]);
  expect(fixture.closes).toHaveBeenCalledTimes(2);
  expect(await reopened.files.list(prefix)).toEqual([key]);
  const lease = await reopened.files.open(key);
  try {
    expect(lease?.uri).toBe(
      `${fixture.documentDirectory}client-content/podcast-clips/${key}`,
    );
    expectBinaryBytes(readFileSync(fileURLToPath(lease!.uri)), bytes);
  } finally {
    lease?.release();
  }
});

it("coalesces peak extraction, reuses the on-disk envelope and evicts it with the exact audio", async () => {
  const { owner, context, storage } = await persistentClipOwner(async () =>
    audioResponse(),
  );
  const key = `${prefix}${clip.asset_id}-${clip.asset_sha256}.m4a`;
  const file = await owner.open(context, clip);
  const other = await owner.open(context, clip, { localOnly: true });
  const expected = Uint8Array.from({ length: 192 }, (_, i) => (i * 17) % 256);
  let resolve!: (values: number[]) => void;
  fixture.peaks.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const first = file.waveform!(),
    second = other.waveform!();
  expect(fixture.peaks).toHaveBeenCalledExactlyOnceWith(file.uri, 192);
  file.release();
  resolve(Array.from(expected));
  expect(await first).toBeNull();
  expect(await file.waveform!()).toBeNull();
  expectBinaryBytes(await second, expected);
  other.release();
  const reopened = await owner.open(context, clip, { localOnly: true });
  expectBinaryBytes(await reopened.waveform!(), expected);
  expect(fixture.peaks).toHaveBeenCalledTimes(1);
  expect(await storage.files.list(prefix)).toEqual([key]);
  reopened.release();
  await storage.files.remove(key);
  expect(readdirSync(root())).toEqual([]);
});

async function persistentClipOwner(request: NavigationRequest) {
  const filename = join(directory, "business.sqlite");
  const database = await createLocalSqliteFixture(filename);
  const runtime = new LocalDataRuntime(async () => database.storage);
  runtime.setAvailable(false);
  runtime.setScope(scope);
  let closed = false;
  const close = () => {
    if (!closed) {
      runtime.dispose();
      database.close();
      closed = true;
    }
  };
  cleanup.push(close);
  const context = await runtime.context();
  const storage = createMobilePodcastClipAudioStorage();
  return {
    context,
    storage,
    owner: createPodcastClipAudioOwner(storage, request),
    close,
  };
}
// Deterministic binary payload at the observed Clip response size. This tests
// publication/integrity, not native audio decoding or real-server equivalence.
const audio = new Uint8Array(83_360);
audio.set([0, 0, 0, 24, 102, 116, 121, 112, 77, 52, 65, 32]);
for (let i = 12; i < audio.length; i++) audio[i] = i % 256;
const clip = { asset_id: 2, asset_sha256: sha256(audio) };
const retention = {
  kind: "revision",
  key: `podcast-review-audio/${clip.asset_id}/v1`,
  revision: clip.asset_sha256,
  etag: `"${clip.asset_sha256}"`,
};
const audioResponse = () =>
  new Response(audio.slice(), {
    headers: {
      "Content-Type": "audio/mp4",
      "Content-Length": String(audio.length),
      "Cache-Control": "private, max-age=0",
      "X-NoQuitLingo-Local-Retention": "v1",
      "X-NoQuitLingo-Content-Key": retention.key,
      "X-NoQuitLingo-Content-Revision": retention.revision,
      ETag: retention.etag,
    },
  });
const audioRows = async (
  context: Awaited<ReturnType<LocalDataRuntime["context"]>>,
) =>
  (
    await context.query({
      collection: "resource-snapshots",
      parent: "clip:audio",
      limit: 10,
    })
  ).records;

it("publishes verified Clip bytes through the real owner and restores readiness after a SQL/file-owner reopen offline", async () => {
  const request = vi.fn<NavigationRequest>(async () => audioResponse());
  const first = await persistentClipOwner(request);
  const commit = vi.spyOn(first.context, "commit");
  await first.owner.prepare(first.context, clip);
  expect(request).toHaveBeenCalledExactlyOnceWith(
    `/api/podcast-review/assets/${clip.asset_id}`,
    {
      signal: expect.any(AbortSignal),
      headers: { Accept: "audio/mp4" },
    },
  );
  expect(fixture.reads.mock.invocationCallOrder.at(-1)!).toBeLessThan(
    commit.mock.invocationCallOrder[0],
  );
  expect(await first.owner.ready(first.context, clip)).toBe(true);
  const key = `${prefix}${clip.asset_id}-${clip.asset_sha256}.m4a`;
  expectBinaryBytes(readFileSync(join(root(), key)), audio);
  const rows = await audioRows(first.context);
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({
    id: clipAudioIdentity(clip),
    revision: clip.asset_sha256,
    value: { key, bytes: audio.length, mime: "audio/mp4", retention },
  });
  expect(readdirSync(root())).toEqual([key]);
  first.close();
  expect(first.context.signal.aborted).toBe(true);

  request.mockReset().mockRejectedValue(new TypeError("offline"));
  fixture.writes.mockClear();
  fixture.digest.mockClear();
  const reopened = await persistentClipOwner(request);
  expect(await audioRows(reopened.context)).toEqual(rows);
  expect(await reopened.owner.ready(reopened.context, clip)).toBe(true);
  const lease = await reopened.owner.open(reopened.context, clip, {
    localOnly: true,
  });
  try {
    expect(lease.uri).toBe(
      `${fixture.documentDirectory}client-content/podcast-clips/${key}`,
    );
    expectBinaryBytes(readFileSync(fileURLToPath(lease.uri)), audio);
  } finally {
    lease.release();
  }
  await reopened.owner.prepare(reopened.context, clip);
  expect(request).not.toHaveBeenCalled();
  expect(fixture.writes).not.toHaveBeenCalled();
  const binaryInputs = fixture.digest.mock.calls
    .map(([, bytes]) => bytes as Uint8Array)
    .filter((bytes) => bytes.byteLength === audio.length);
  expect(binaryInputs.length).toBeGreaterThan(0);
  for (const bytes of binaryInputs) expectBinaryBytes(bytes, audio);
  expect(await audioRows(reopened.context)).toEqual(rows);

  // Metadata alone cannot make a same-length corrupt retained file playable.
  writeFileSync(join(root(), key), new Uint8Array(audio.length));
  expect(await reopened.owner.ready(reopened.context, clip)).toBe(false);
  await expect(
    reopened.owner.open(reopened.context, clip, { localOnly: true }),
  ).rejects.toThrow("missing");
  expect(request).not.toHaveBeenCalled();
  expect(await audioRows(reopened.context)).toEqual(rows);
});

it("does not publish readiness after a native file write fails, and cleans staging before an explicit retry", async () => {
  const request = vi.fn<NavigationRequest>(async () => audioResponse());
  const { context, owner } = await persistentClipOwner(request);
  fixture.writes.mockImplementationOnce(() => {
    throw new Error("native disk write failed");
  });
  await expect(owner.prepare(context, clip)).rejects.toThrow(
    "native disk write failed",
  );
  expect(fixture.closes).toHaveBeenCalledOnce();
  expect(fixture.moves).not.toHaveBeenCalled();
  expect(readdirSync(root())).toEqual([]);
  expect(await audioRows(context)).toEqual([]);
  expect(await owner.ready(context, clip)).toBe(false);
  await expect(owner.open(context, clip, { localOnly: true })).rejects.toThrow(
    "missing",
  );
  expect(request).toHaveBeenCalledOnce();

  await owner.prepare(context, clip);
  expect(await owner.ready(context, clip)).toBe(true);
  expect(await audioRows(context)).toHaveLength(1);
  expect(request).toHaveBeenCalledTimes(2);
});

it("rejects a mismatched completed-body digest without publishing any file or readiness", async () => {
  const request = vi.fn<NavigationRequest>(async () => {
    const response = audioResponse();
    const corrupt = audio.slice();
    corrupt[12] ^= 0xff;
    return new Response(corrupt, { headers: response.headers });
  });
  const { context, owner } = await persistentClipOwner(request);
  await expect(owner.prepare(context, clip)).rejects.toThrow("invalid-data");
  expect(await audioRows(context)).toEqual([]);
  expect(await owner.ready(context, clip)).toBe(false);
  expect(fixture.writes).not.toHaveBeenCalled();
  expect(fixture.moves).not.toHaveBeenCalled();
});
