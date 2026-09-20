import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

const mocks = vi.hoisted(() => ({
  generation: 0,
  prepare: vi.fn(),
  transcript: vi.fn(),
  authFetch: vi.fn(),
}));
vi.mock("@lumoralingo/api", () => ({
  authService: {
    getSessionScope: () => "owner-a",
    captureRuntimeGuard: () => {
      const generation = mocks.generation;
      return () => generation === mocks.generation;
    },
    authFetch: mocks.authFetch,
  },
}));
vi.mock("../api/audiobook", () => ({
  prepareRssAudiobookDownload: mocks.prepare,
  getRssAudiobookTranscript: mocks.transcript,
}));
vi.mock("./mediaUrl", () => ({
  resolveBackendResourceUrl: (url: string) => url,
}));

const audio = new TextEncoder().encode("verified audio");
const mediaRevision = bytesToHex(sha256(audio));
const book = { id: "book", title: "Book", chapters: [{ track_id: "track" }] };
const chapter = {
  track_id: "track",
  track_index: 0,
  title: "One",
  file_size_bytes: audio.length,
  media_revision: "source",
  availability: "available" as const,
};
let payloads: Map<string, Response>;
let downloads: typeof import("./audiobookDownloads");

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.generation = 0;
  vi.stubGlobal("indexedDB", new IDBFactory());
  vi.stubGlobal("BroadcastChannel", undefined);
  payloads = new Map();
  vi.stubGlobal("caches", {
    open: async () => ({
      put: async (key: string, response: Response) => {
        payloads.set(
          key,
          new Response(await response.arrayBuffer(), {
            headers: response.headers,
          }),
        );
      },
      match: async (key: string) => payloads.get(key)?.clone(),
      delete: async (key: string) => payloads.delete(key),
    }),
  });
  mocks.prepare.mockResolvedValue({
    media_revision: mediaRevision,
    content_length: audio.length,
    content_type: "audio/mpeg",
    download_url: "/audio",
  });
  mocks.authFetch.mockImplementation(async () => new Response(audio));
  mocks.transcript.mockResolvedValue({ status: "missing" });
  downloads = await import("./audiobookDownloads");
});
afterEach(() => vi.unstubAllGlobals());

describe("audiobook download publication", () => {
  it("verifies bytes and atomically stores the admitted record", async () => {
    const record = await downloads.downloadAudiobookChapter({ book, chapter });
    expect(record.mediaRevision).toBe(mediaRevision);
    expect(await downloads.listAudiobookDownloads("owner-a")).toEqual([record]);
    expect(await downloads.hasAudiobookDownloadBinding("owner-a")).toBe(true);
  });

  it.each(["account-return", "revoke", "cancel"] as const)(
    "cannot publish after %s during transcript retention",
    async (action) => {
      const started = Promise.withResolvers<void>();
      const retained = Promise.withResolvers<{ status: string }>();
      mocks.transcript.mockImplementationOnce(() => {
        started.resolve();
        return retained.promise;
      });
      const controller = new AbortController();
      const pending = downloads.downloadAudiobookChapter({
        book,
        chapter,
        signal: controller.signal,
      });
      const rejected = expect(pending).rejects.toMatchObject({
        name: "AbortError",
      });
      await started.promise;
      if (action === "account-return") mocks.generation += 2; // A → B → A
      if (action === "revoke")
        await downloads.revokeAudiobookDownloadOwnerAdmission("owner-a");
      if (action === "cancel") controller.abort();
      retained.resolve({ status: "missing" });
      await rejected;
      expect(await downloads.listAudiobookDownloads("owner-a")).toEqual([]);
      expect(await downloads.hasAudiobookDownloadBinding("owner-a")).toBe(
        false,
      );
      expect(payloads.size).toBe(0);
    },
  );
});
