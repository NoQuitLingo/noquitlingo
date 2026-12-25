// @vitest-environment jsdom

import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory } from "fake-indexeddb";
import { Blob as NodeBlob } from "node:buffer";
import { sha256 } from "@noble/hashes/sha2.js";
import { bytesToHex } from "@noble/hashes/utils.js";

const mocks = vi.hoisted(() => ({
  generation: 0,
  access: vi.fn(),
  refresh: vi.fn(),
  transcript: vi.fn(),
  authFetch: vi.fn(),
  store: vi.fn(),
  exists: vi.fn(),
  remove: vi.fn(),
  admit: vi.fn(),
  revoke: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock("@noquitlingo/api", () => ({
  authService: {
    getSessionScope: () => "owner-a",
    captureRuntimeGuard: () => {
      const generation = mocks.generation;
      return () => generation === mocks.generation;
    },
    authFetch: mocks.authFetch,
  },
}));
// Keep the real manifest/progress/study rules without cold-loading every UI hook
// through the shared barrel inside the per-test IndexedDB reset deadline.
vi.mock("@noquitlingo/shared", async () => ({
  ...(await import("../../../../packages/shared/src/utils/audioDownloadManifest")),
  ...(await import("../../../../packages/shared/src/utils/audiobookOffline")),
  ...(await import("../../../../packages/shared/src/utils/audiobookProgress")),
  ...(await import("../../../../packages/shared/src/utils/audiobookStudyBasket")),
}));
vi.mock("../api/audiobook", () => ({
  getRssAudiobookMediaAccess: mocks.access,
  refreshRssAudiobookChapterMedia: mocks.refresh,
  getRssAudiobookTranscript: mocks.transcript,
}));
vi.mock("./mediaUrl", () => ({
  resolveBackendResourceUrl: (url: string) =>
    new URL(url, "https://backend.test").href,
}));
const audio = new TextEncoder().encode("verified audio");
const mediaRevision = bytesToHex(sha256(audio));
const sourceRevision = "b".repeat(64);
const book = { id: "book", title: "Book", chapters: [{ track_id: "track" }] };
const chapter = {
  track_id: "track",
  track_index: 0,
  title: "One",
  file_size_bytes: null,
  media_revision: sourceRevision,
  availability: "available" as const,
};
const access = {
  book_id: "book",
  track_id: "track",
  track_index: 0,
  source_revision: sourceRevision,
  content_length: null,
  content_type: "audio/mpeg",
  audio_url: "https://publisher.test/one.mp3",
  download_source_url:
    "https://backend.test/api/content/audiobook/books/book/chapters/track/download-source?media_token=approved",
  relay_url: null,
  expires_in: 300,
};
const nativeResult = {
  ok: true,
  storageRef: `noquitlingo-audiobook://download/${"a".repeat(48)}/${"b".repeat(48)}`,
  byteSize: audio.length,
  sha256: mediaRevision,
  contentType: "audio/mpeg",
};
let payloads: Map<string, Response>;
let downloads: typeof import("./audiobookDownloads");
beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  mocks.generation = 0;
  vi.stubGlobal("indexedDB", new IDBFactory());
  // Match the Node Fetch/Response implementation used by this jsdom harness.
  vi.stubGlobal("Blob", NodeBlob);
  vi.stubGlobal("BroadcastChannel", undefined);
  window.noQuitLingoDesktop = {
    storeAudiobookDownload: mocks.store,
    hasAudiobookDownload: mocks.exists,
    removeAudiobookDownload: mocks.remove,
    admitAudiobookDownloadOwner: mocks.admit,
    revokeAudiobookDownloadOwner: mocks.revoke,
    cancelAudiobookDownload: mocks.cancel,
  } as unknown as Window["noQuitLingoDesktop"];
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
  mocks.access.mockResolvedValue(access);
  mocks.refresh.mockResolvedValue(access);
  mocks.store.mockResolvedValue(nativeResult);
  mocks.exists.mockResolvedValue(true);
  mocks.remove.mockResolvedValue(true);
  mocks.admit.mockResolvedValue(true);
  mocks.revoke.mockResolvedValue(true);
  mocks.cancel.mockResolvedValue(true);
  mocks.transcript.mockResolvedValue({ status: "missing" });
  downloads = await import("./audiobookDownloads");
});
afterEach(() => {
  delete window.noQuitLingoDesktop;
  vi.unstubAllGlobals();
});

describe("Desktop audiobook manifest publication", () => {
  it("passes only a backend capability to main, retaining local hash separately from source hints", async () => {
    const record = await downloads.downloadAudiobookChapter({ book, chapter });
    expect(record.mediaRevision).toBe(mediaRevision);
    expect(record.sourceRevision).toBe(sourceRevision);
    expect(await downloads.listAudiobookDownloads("owner-a")).toEqual([record]);
    expect(await downloads.hasAudiobookDownloadBinding("owner-a")).toBe(true);
    expect(mocks.store.mock.calls[0][0]).toEqual({
      ownerScope: "owner-a",
      bookId: "book",
      trackId: "track",
      sourceRevision,
      transferId: expect.any(String),
      sourceUrl: access.download_source_url,
    });
    expect(mocks.authFetch).not.toHaveBeenCalled();
    expect(payloads.size).toBe(0);
  });

  it("retains an optional cover through the active backend resolver without redirecting credentials", async () => {
    const bytes = new Uint8Array([1, 2, 3]);
    mocks.authFetch.mockResolvedValue(
      new Response(bytes, {
        headers: { "Content-Type": "image/png", "Content-Length": "3" },
      }),
    );
    const record = await downloads.downloadAudiobookChapter({
      book: {
        ...book,
        cover_image_url: "/api/content/audiobook/books/book/cover",
      },
      chapter,
    });
    expect(mocks.authFetch).toHaveBeenCalledWith(
      "https://backend.test/api/content/audiobook/books/book/cover",
      expect.objectContaining({ credentials: "omit", redirect: "error" }),
    );
    expect(record.artworkStorageRef).toBeTruthy();
    expect(
      new Uint8Array(
        await payloads.get(record.artworkStorageRef!)!.arrayBuffer(),
      ),
    ).toEqual(bytes);
  });

  it("never sends app credentials to a publisher cover URL", async () => {
    const record = await downloads.downloadAudiobookChapter({
      book: { ...book, cover_image_url: "https://publisher.test/cover.png" },
      chapter,
    });
    expect(record.mediaRevision).toBe(mediaRevision);
    expect(record.artworkStorageRef).toBeNull();
    expect(mocks.authFetch).not.toHaveBeenCalled();
    expect(payloads.size).toBe(0);
  });

  it("keeps verified audio when the optional cover request fails", async () => {
    mocks.authFetch.mockRejectedValue(new TypeError("Redirect blocked"));
    const record = await downloads.downloadAudiobookChapter({
      book: {
        ...book,
        cover_image_url: "/api/content/audiobook/books/book/cover",
      },
      chapter,
    });
    expect(record.mediaRevision).toBe(mediaRevision);
    expect(record.artworkStorageRef).toBeNull();
    expect(await downloads.listAudiobookDownloads("owner-a")).toEqual([record]);
    expect(payloads.size).toBe(0);
  });

  it("supports unknown publisher length and nullable native progress totals", async () => {
    const progress = vi.fn();
    mocks.store.mockImplementation(async (_request, onProgress) => {
      onProgress({ received: 4, total: null });
      return nativeResult;
    });
    const record = await downloads.downloadAudiobookChapter({
      book,
      chapter,
      onProgress: progress,
    });
    expect(record.byteSize).toBe(audio.length);
    expect(progress).toHaveBeenCalledWith(
      expect.objectContaining({ receivedBytes: 4, totalBytes: null }),
    );
  });

  it.each([0, -1, 2 ** 31 + 1])(
    "never publishes invalid native completion size %s",
    async (byteSize) => {
      mocks.store.mockResolvedValue({ ...nativeResult, byteSize });
      await expect(
        downloads.downloadAudiobookChapter({ book, chapter }),
      ).rejects.toMatchObject({ code: "download_verification_failed" });
      expect(await downloads.listAudiobookDownloads("owner-a")).toEqual([]);
      expect(mocks.refresh).not.toHaveBeenCalled();
    },
  );

  it("refreshes a broken chapter once and retries only a changed publisher source", async () => {
    mocks.store
      .mockResolvedValueOnce({ ok: false, errorCode: "source_unavailable" })
      .mockResolvedValueOnce(nativeResult);
    mocks.refresh.mockResolvedValue({
      ...access,
      source_revision: "d".repeat(64),
      audio_url: "https://publisher.test/two.mp3",
    });
    const record = await downloads.downloadAudiobookChapter({ book, chapter });
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    expect(mocks.store).toHaveBeenCalledTimes(2);
    expect(record.sourceRevision).toBe("d".repeat(64));
  });

  it("does not retry an unchanged missing source or a storage failure", async () => {
    mocks.store.mockResolvedValue({
      ok: false,
      errorCode: "source_unavailable",
    });
    await expect(
      downloads.downloadAudiobookChapter({ book, chapter }),
    ).rejects.toMatchObject({ code: "download_transport_failed" });
    expect(mocks.store).toHaveBeenCalledTimes(1);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
    mocks.store.mockResolvedValue({ ok: false, errorCode: "write_failed" });
    mocks.refresh.mockClear();
    await expect(
      downloads.downloadAudiobookChapter({ book, chapter }),
    ).rejects.toThrow();
    expect(mocks.refresh).not.toHaveBeenCalled();
  });

  it("never attaches a different-source transcript to retained audio", async () => {
    mocks.transcript.mockResolvedValue({
      status: "ready",
      source_revision: "d".repeat(64),
      transcript_revision: "t",
      segments: [{ start_time: 0, end_time: 1, text: "Wrong recording" }],
    });
    const record = await downloads.downloadAudiobookChapter({ book, chapter });
    expect(record.transcript).toBeNull();
    expect(record.transcriptRevision).toBeNull();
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
      if (action === "account-return") mocks.generation += 2;
      if (action === "revoke")
        await downloads.revokeAudiobookDownloadOwnerAdmission("owner-a");
      if (action === "cancel") controller.abort();
      retained.resolve({ status: "missing" });
      await rejected;
      expect(await downloads.listAudiobookDownloads("owner-a")).toEqual([]);
      expect(await downloads.hasAudiobookDownloadBinding("owner-a")).toBe(
        false,
      );
      if (action === "account-return")
        expect(mocks.remove).not.toHaveBeenCalled();
      expect(payloads.size).toBe(0);
    },
  );

  it("ordinary browsers cannot acquire or admit audiobook payloads", async () => {
    delete window.noQuitLingoDesktop;
    expect(downloads.supportsAudiobookDownloads()).toBe(false);
    await expect(
      downloads.downloadAudiobookChapter({ book, chapter }),
    ).rejects.toMatchObject({ code: "download_unsupported" });
    expect(await downloads.listAudiobookDownloads()).toEqual([]);
    expect(await downloads.hasAudiobookDownloadBinding("owner-a")).toBe(false);
    expect(mocks.access).not.toHaveBeenCalled();
    expect(mocks.store).not.toHaveBeenCalled();
  });
});
