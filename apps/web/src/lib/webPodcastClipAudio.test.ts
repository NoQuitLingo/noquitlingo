import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createPodcastClipAudioOwner,
  type LocalReadContext,
} from "@noquitlingo/shared/local-data";
import type {
  DesktopDirectoryEntry,
  DesktopDirectoryPage,
} from "../utils/desktopBridge";
import { createWebPodcastClipAudioStorage } from "./webPodcastClipAudio";

vi.mock("idb-keyval", () => ({
  createStore: vi.fn(() => ({})),
  get: vi.fn(),
  set: vi.fn(),
  del: vi.fn(),
  keys: vi.fn(),
}));

const directory = "D:/appdata/noquitlingo/client-content/podcast-clips";
const scopeHash = "a".repeat(64),
  otherScope = "b".repeat(64),
  assetHash = "c".repeat(64);
const prefix = `${scopeHash}-`;
const key = (id: number, scope = scopeHash) =>
  `${scope}-${id}-${assetHash}.m4a`;
const entry = (name: string, isDirectory = false): DesktopDirectoryEntry => ({
  name,
  path: `${directory}/${name}`,
  isDirectory,
  size: 32,
  mtimeMs: 10,
});
const partial = (
  entries: DesktopDirectoryEntry[],
  nextCursor: string,
): DesktopDirectoryPage => ({
  status: "partial",
  entries,
  nextCursor,
});
const complete = (
  entries: DesktopDirectoryEntry[] = [],
): DesktopDirectoryPage => ({
  status: "complete",
  entries,
  nextCursor: null,
});
const shell = {
  getSystemPath: vi.fn(),
  listDirectoryPage: vi.fn(),
  listDirectory: vi.fn(),
  statPath: vi.fn(),
  deletePath: vi.fn(),
  saveFileToPath: vi.fn(),
};

beforeEach(() => {
  vi.resetAllMocks();
  shell.getSystemPath.mockResolvedValue("D:/appdata");
  shell.statPath.mockResolvedValue({
    exists: true,
    isDirectory: false,
    size: 32,
    mtimeMs: 10,
  });
  shell.deletePath.mockResolvedValue(true);
  vi.stubGlobal("window", { noQuitLingoDesktop: shell });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function ownerFixture() {
  const bytes = new Uint8Array(32).fill(7);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const clip = { asset_id: 2, asset_sha256: hash };
  const storage = createWebPodcastClipAudioStorage();
  storage.sha256 = async (value) =>
    createHash("sha256").update(value).digest("hex");
  const context: LocalReadContext = {
    scope: "desktop-clip-owner",
    signal: new AbortController().signal,
    query: vi.fn(async () => ({ records: [], next: null })),
    checkpoint: vi.fn(async () => null),
    commit: vi.fn(async () => ({
      status: "committed" as const,
      sequence: 1,
      collections: [],
    })),
  };
  const scope = createHash("sha256").update(context.scope).digest("hex");
  const request = vi.fn(
    async () =>
      new Response(bytes.slice(), {
        headers: {
          "Content-Type": "audio/mp4",
          "Content-Length": String(bytes.length),
          "Cache-Control": "private, max-age=0",
          "X-NoQuitLingo-Local-Retention": "v1",
          "X-NoQuitLingo-Content-Key": `podcast-review-audio/${clip.asset_id}/v1`,
          "X-NoQuitLingo-Content-Revision": hash,
          ETag: `"${hash}"`,
        },
      }),
  );
  const owner = createPodcastClipAudioOwner(storage, request);
  return { storage, owner, context, clip, scope, bytes };
}

describe("Desktop Clip audio directory listing", () => {
  it("collects all pages serially and returns only valid same-scope audio files", async () => {
    const firstKey = key(1),
      secondKey = key(2),
      directoryKey = key(3);
    shell.listDirectoryPage
      .mockResolvedValueOnce(partial([entry(firstKey)], firstKey))
      .mockImplementationOnce(async (_path, after) => {
        expect(after).toBe(firstKey);
        return complete([
          entry(secondKey),
          entry(directoryKey, true),
          entry(key(4, otherScope)),
          entry("notes.txt"),
        ]);
      });
    const storage = createWebPodcastClipAudioStorage();
    expect(await storage.files.list(prefix)).toEqual([firstKey, secondKey]);
    expect(shell.listDirectoryPage.mock.calls).toEqual([
      [directory, undefined],
      [directory, firstKey],
    ]);
    expect(shell.listDirectory).not.toHaveBeenCalled();
  });

  it("accepts a missing cache directory only as explicit complete empty", async () => {
    shell.listDirectoryPage.mockResolvedValue(complete());
    expect(await createWebPodcastClipAudioStorage().files.list(prefix)).toEqual(
      [],
    );
  });

  it("continues an empty partial page whose scanned files vanished", async () => {
    shell.listDirectoryPage
      .mockResolvedValueOnce(partial([], key(1)))
      .mockResolvedValueOnce(complete([entry(key(2))]));
    expect(await createWebPodcastClipAudioStorage().files.list(prefix)).toEqual(
      [key(2)],
    );
  });

  it.each([
    ["unavailable", { status: "unavailable", entries: [], nextCursor: null }],
    ["missing cursor", { status: "partial", entries: [], nextCursor: null }],
    ["non-advancing cursor", partial([], key(1))],
    ["backwards entries", complete([entry(key(1))])],
    ["invalid entry", complete([{} as DesktopDirectoryEntry])],
    [
      "unexpected path",
      complete([{ ...entry(key(2)), path: `D:/elsewhere/${key(2)}` }]),
    ],
    ["old array response", []],
  ])("rejects the entire listing on a second-page %s", async (_label, page) => {
    shell.listDirectoryPage
      .mockResolvedValueOnce(partial([entry(key(1))], key(1)))
      .mockResolvedValueOnce(page);
    await expect(
      createWebPodcastClipAudioStorage().files.list(prefix),
    ).rejects.toThrow("Clip storage unavailable");
    expect(shell.listDirectoryPage).toHaveBeenCalledTimes(2);
    expect(shell.deletePath).not.toHaveBeenCalled();
    expect(shell.saveFileToPath).not.toHaveBeenCalled();
  });

  it("rejects IPC failure without returning the first page", async () => {
    shell.listDirectoryPage
      .mockResolvedValueOnce(partial([entry(key(1))], key(1)))
      .mockRejectedValueOnce(new Error("IPC failed"));
    await expect(
      createWebPodcastClipAudioStorage().files.list(prefix),
    ).rejects.toThrow("Clip storage unavailable");
  });

  it("does not clean or publish through the real owner when the second page fails", async () => {
    const { storage, owner, context, clip, scope } = ownerFixture();
    const orphan = key(1, scope);
    const remove = vi.spyOn(storage.files, "remove"),
      write = vi.spyOn(storage.files, "write");
    shell.listDirectoryPage
      .mockResolvedValueOnce(partial([entry(orphan)], orphan))
      .mockImplementationOnce(async () => {
        expect(remove).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        return { status: "unavailable", entries: [], nextCursor: null };
      });
    await expect(owner.prepare(context, clip)).rejects.toThrow(
      "Clip storage unavailable",
    );
    expect(shell.listDirectoryPage).toHaveBeenCalledTimes(2);
    expect(remove).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(context.commit).not.toHaveBeenCalled();
    expect(shell.deletePath).not.toHaveBeenCalled();
    expect(shell.saveFileToPath).not.toHaveBeenCalled();
  });

  it("lets the real owner clean same-scope orphans only after the final page", async () => {
    const { storage, owner, context, clip, scope, bytes } = ownerFixture();
    const orphan = key(1, scope),
      foreign = key(1, scope === scopeHash ? otherScope : scopeHash);
    const remove = vi.spyOn(storage.files, "remove");
    const write = vi.spyOn(storage.files, "write").mockResolvedValue(undefined);
    vi.spyOn(storage.files, "read").mockResolvedValue(bytes);
    const ordered = [entry(orphan), entry(foreign)].sort((a, b) =>
      a.name < b.name ? -1 : 1,
    );
    shell.listDirectoryPage
      .mockResolvedValueOnce(partial([ordered[0]], ordered[0].name))
      .mockImplementationOnce(async () => {
        expect(remove).not.toHaveBeenCalled();
        expect(write).not.toHaveBeenCalled();
        return complete([ordered[1]]);
      });
    await owner.prepare(context, clip);
    expect(remove).toHaveBeenCalledExactlyOnceWith(orphan);
    expect(shell.deletePath).toHaveBeenCalledExactlyOnceWith(
      `${directory}/${orphan}`,
    );
    expect(write).toHaveBeenCalledOnce();
    expect(context.commit).toHaveBeenCalledOnce();
  });

  it("refuses an older shell through the real owner without consulting its array API", async () => {
    const { listDirectoryPage: _unused, ...oldShell } = shell;
    vi.stubGlobal("window", { noQuitLingoDesktop: oldShell });
    shell.listDirectory.mockResolvedValue([entry(key(1))]);
    const { storage, owner, context, clip } = ownerFixture();
    const remove = vi.spyOn(storage.files, "remove"),
      write = vi.spyOn(storage.files, "write");
    await expect(owner.prepare(context, clip)).rejects.toThrow(
      "Clip storage unavailable",
    );
    expect(shell.listDirectory).not.toHaveBeenCalled();
    expect(remove).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
    expect(context.commit).not.toHaveBeenCalled();
  });
});
